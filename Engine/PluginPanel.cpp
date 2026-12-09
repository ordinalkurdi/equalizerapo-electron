#include "stdafx.h"
#include <objbase.h>
#include <ole2.h>
#include <atomic>
#include <future>
#include <map>
#include <mutex>
#include <sstream>
#include <thread>
#include <unordered_map>
#include <vector>
#include "helpers/VSTPluginLibrary.h"
#include "helpers/VSTPluginInstance.h"
#include "CaptureTap.h"
#include "helpers/LevelTap.h"
#include "PluginPanel.h"

namespace eapo
{
namespace
{
	const wchar_t* kClassName = L"EapoPluginPanel";

	// Windows timers are ~15.6 ms coarse by default, and on current Windows they are coalesced further when the
	// machine is busy. Plug-in editors animate from their own Win32 timers (SetTimer), so they skip frames and the
	// window looks like it runs at a few fps. Every audio host raises the timer resolution while an editor is open;
	// do the same here, process wide and refcounted over all panels, so it is given back when the last one closes.
	struct TimerResolution
	{
		UINT(WINAPI* begin)(UINT) = nullptr;
		UINT(WINAPI* end)(UINT) = nullptr;
		std::mutex mutex;
		int users = 0;

		void acquire()
		{
			if (!begin)
				return;
			std::lock_guard<std::mutex> lock(mutex);
			if (users++ == 0)
				begin(1);
		}

		void release()
		{
			if (!end)
				return;
			std::lock_guard<std::mutex> lock(mutex);
			if (users > 0 && --users == 0)
				end(1);
		}
	};

	TimerResolution& timerResolution()
	{
		static TimerResolution tr;
		static std::once_flag once;
		std::call_once(once, [&]() {
			// looked up dynamically: no import library needed for winmm
			if (HMODULE winmm = LoadLibraryW(L"winmm.dll"))
			{
				tr.begin = reinterpret_cast<UINT(WINAPI*)(UINT)>(GetProcAddress(winmm, "timeBeginPeriod"));
				tr.end = reinterpret_cast<UINT(WINAPI*)(UINT)>(GetProcAddress(winmm, "timeEndPeriod"));
				if (!tr.begin || !tr.end)
				{
					FreeLibrary(winmm);
					tr.begin = nullptr;
					tr.end = nullptr;
				}
			}
		});
		return tr;
	}

	// Keeps the high timer resolution for as long as one panel exists (see timerResolution()).
	struct TimerResolutionScope
	{
		TimerResolutionScope() { timerResolution().acquire(); }
		~TimerResolutionScope() { timerResolution().release(); }
	};

	std::vector<std::wstring> tokenize(const std::wstring& s)
	{
		std::vector<std::wstring> tokens;
		size_t i = 0;
		while (i < s.size())
		{
			while (i < s.size() && iswspace(s[i]))
				i++;
			if (i >= s.size())
				break;
			std::wstring cur;
			if (s[i] == L'"')
			{
				i++;
				while (i < s.size())
				{
					if (s[i] == L'"')
					{
						if (i + 1 < s.size() && s[i + 1] == L'"') // "" = a quote inside quotes
						{
							cur += L'"';
							i += 2;
							continue;
						}
						i++;
						break;
					}
					cur += s[i++];
				}
			}
			else
				while (i < s.size() && !iswspace(s[i]))
					cur += s[i++];
			tokens.push_back(cur);
		}
		return tokens;
	}

	struct PluginState
	{
		std::wstring chunk;
		std::unordered_map<std::wstring, float> params;
		bool liveMonitor = false;
	};

	PluginState parseExtra(const std::wstring& extra)
	{
		PluginState st;
		std::vector<std::wstring> t = tokenize(extra);
		for (size_t k = 0; k < t.size(); k++)
		{
			if (t[k] == L"ChunkData" && k + 1 < t.size())
				st.chunk = t[++k];
			else if (t[k] == L"LiveMonitor" && k + 1 < t.size())
			{
				const std::wstring& v = t[++k];
				st.liveMonitor = v == L"on" || v == L"1" || v == L"true";
			}
			else if (k + 1 < t.size())
			{
				st.params[t[k]] = wcstof(t[k + 1].c_str(), NULL);
				k++;
			}
		}
		return st;
	}

	std::wstring buildExtra(const PluginState& st)
	{
		std::wostringstream o;
		if (!st.chunk.empty())
			o << L"ChunkData \"" << st.chunk << L"\"";
		else
			for (const auto& kv : st.params)
			{
				std::wstring name = kv.first;
				if (name.find(L' ') != std::wstring::npos || name.find(L'"') != std::wstring::npos)
				{
					std::wstring q = L"\"";
					for (wchar_t c : name)
						q += c == L'"' ? std::wstring(L"\"\"") : std::wstring(1, c);
					name = q + L"\"";
				}
				o << (o.tellp() > 0 ? L" " : L"") << name << L" " << kv.second;
			}
		if (st.liveMonitor)
			o << (o.tellp() > 0 ? L" " : L"") << L"LiveMonitor on";
		return o.str();
	}

	// Plug-ins are not ours: a crash inside one must not take the audio engine down. (No C++ objects in these functions.)
	bool safeRead(VSTPluginInstance* effect, std::wstring& chunk, std::unordered_map<std::wstring, float>& params)
	{
		__try
		{
			effect->readFromEffect(chunk, params);
			return true;
		}
		__except (EXCEPTION_EXECUTE_HANDLER)
		{
			return false;
		}
	}

	void safeIdle(VSTPluginInstance* effect)
	{
		__try
		{
			effect->doIdle();
		}
		__except (EXCEPTION_EXECUTE_HANDLER)
		{
		}
	}

	bool safePrepare(VSTPluginInstance* effect, float rate, int block)
	{
		__try
		{
			effect->prepareForProcessing(rate, block);
			effect->startProcessing();
			return true;
		}
		__except (EXCEPTION_EXECUTE_HANDLER)
		{
			return false;
		}
	}

	bool safeProcess(VSTPluginInstance* effect, float** in, float** out, int frames, bool replacing)
	{
		__try
		{
			// same choice as VSTPluginFilter: processReplacing when the plug-in has it (many VST2 plug-ins leave the
			// old accumulating process() empty, so their meters would never move)
			if (replacing)
				effect->processReplacing(in, out, frames);
			else
				effect->process(in, out, frames);
			return true;
		}
		__except (EXCEPTION_EXECUTE_HANDLER)
		{
			return false;
		}
	}

	void safeStopProcessing(VSTPluginInstance* effect)
	{
		__try
		{
			effect->stopProcessing();
		}
		__except (EXCEPTION_EXECUTE_HANDLER)
		{
		}
	}

	// Brings a window of this (background) process in front of the foreground app. SetForegroundWindow alone is
	// refused for a process that did not receive the last input, so attach to the foreground thread for a moment.
	void bringToFront(HWND wnd)
	{
		// The engine is started by Node with windowHide, i.e. STARTUPINFO says SW_HIDE and Windows applies that to the
		// FIRST ShowWindow() call of the process - the first panel would stay invisible (or end up behind everything).
		// SWP_SHOWWINDOW is not affected by it.
		if (!IsWindowVisible(wnd))
			SetWindowPos(wnd, NULL, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW);
		HWND fg = GetForegroundWindow();
		DWORD fgThread = fg ? GetWindowThreadProcessId(fg, NULL) : 0;
		DWORD me = GetCurrentThreadId();
		bool attached = fgThread != 0 && fgThread != me && AttachThreadInput(me, fgThread, TRUE);
		if (IsIconic(wnd))
			ShowWindow(wnd, SW_RESTORE);
		SetWindowPos(wnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
		SetWindowPos(wnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
		BringWindowToTop(wnd);
		SetForegroundWindow(wnd);
		if (attached)
			AttachThreadInput(me, fgThread, FALSE);
	}

	// keeps the whole window on the monitor that contains `anchor`
	void clampToMonitor(HWND wnd, POINT anchor, bool moveToAnchor)
	{
		RECT r;
		GetWindowRect(wnd, &r);
		int w = r.right - r.left, h = r.bottom - r.top;
		MONITORINFO mi = {sizeof(mi)};
		GetMonitorInfoW(MonitorFromPoint(anchor, MONITOR_DEFAULTTONEAREST), &mi);
		int x = moveToAnchor ? anchor.x + 16 : r.left;
		int y = moveToAnchor ? anchor.y + 16 : r.top;
		x = (std::max)((int)mi.rcWork.left, (std::min)(x, (int)mi.rcWork.right - w));
		y = (std::max)((int)mi.rcWork.top, (std::min)(y, (int)mi.rcWork.bottom - h));
		SetWindowPos(wnd, NULL, x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
	}

	void safeDispatch(const MSG* msg)
	{
		__try
		{
			DispatchMessageW(msg);
		}
		__except (EXCEPTION_EXECUTE_HANDLER)
		{
		}
	}

	std::wstring utf8ToWide(const std::string& s)
	{
		if (s.empty())
			return L"";
		int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), NULL, 0);
		std::wstring w(n, L'\0');
		MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], n);
		return w;
	}

	const wchar_t* libraryError(int result)
	{
		switch (result)
		{
		case AbstractLibrary::FILE_NOT_FOUND: return L"Plug-in file not found.";
		case AbstractLibrary::LOADING_FAILED: return L"The plug-in could not be loaded.";
		case AbstractLibrary::FUNCTIONS_MISSING: return L"The file is not a VST plug-in (functions missing).";
		case AbstractLibrary::WRONG_ARCHITECTURE: return L"Wrong architecture: only 64-bit plug-ins are supported.";
		default: return L"The plug-in could not be loaded.";
		}
	}
}

struct Panel
{
	std::string stripId;
	std::string slotKey;
	std::wstring libraryPath;
	PluginState initial;
	PanelContext context;
	POINT cursor = {0, 0}; // where the user clicked: the window opens next to it

	PluginPanels::StateFn onState;
	PluginPanels::ClosedFn onClosed;

	std::thread thread;
	std::atomic<bool> done{false};
	std::atomic<HWND> hwnd{NULL};

	// Live audio is pushed through the plug-in on its own thread. Doing it from the window thread (WM_TIMER)
	// meant a heavy plug-in blocked its own painting: its editor crawled exactly while it ran here for the
	// meters. Display work only, so the thread stays below normal priority.
	std::thread feedThread;
	std::atomic<bool> feedRun{false};

	std::unique_ptr<VSTPluginInstance> effect;
	PluginState last;
	ULONGLONG lastStatePoll = 0;

	// live audio for the plug-in: the signal that enters this slot in the chain, published by the APO
	// (helpers/LevelTap.cpp). CaptureTap is only a fallback when the APO tap is not available yet.
	static constexpr int kBlock = 1024;
	// One slice never processes more than this much audio. After a stall (device change, plug-in that is
	// slower than real time) the rest is dropped instead of building a backlog of work to chew through.
	static constexpr double kMaxCatchUp = 0.05;
<<<<<<< HEAD
	// Smallest amount of audio handed to the plug-in in one process() call. Feeding a few hundred frames every
	// few milliseconds makes a plug-in run its per-callback work (FFT for analyzers, ...) far more often than any
	// real host, for the same audio. Buffer up to host-like blocks instead.
	static constexpr double kMinBlock = 256.0;
=======
>>>>>>> 3ab0db3f16fa0927b177acc32ff7cb61f6ca58e1
	bool canFeed = false; // setupFeeding() accepted the source device, so there is something to feed
	LevelTap::LevelTapReader levelTap;
	int tapSlot = -1;
	bool useTap = false;
	uint64_t tapPos = 0;
	unsigned tapRate = 0;
	ULONGLONG lastTapProbe = 0;
	ULONGLONG lastTapData = 0; // last time the APO tap actually had audio for us
	CaptureTap tap;
	bool captureActive = false; // the capture stream that also keeps the APO running
	bool feeding = false;
	bool editorChild = false; // the plug-in created its editor window inside ours
	double carry = 0.0;
	LARGE_INTEGER lastTick = {};
	std::vector<float> interleaved;
	std::vector<std::vector<float>> inBuf, outBuf;
	std::vector<float*> inPtr, outPtr;

	void resizeClient(int w, int h)
	{
		HWND wnd = hwnd.load();
		if (!wnd || w <= 0 || h <= 0)
			return;
		RECT r = {0, 0, w, h};
		AdjustWindowRectEx(&r, (DWORD)GetWindowLongPtrW(wnd, GWL_STYLE), FALSE, (DWORD)GetWindowLongPtrW(wnd, GWL_EXSTYLE));
		SetWindowPos(wnd, NULL, 0, 0, r.right - r.left, r.bottom - r.top, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
		clampToMonitor(wnd, cursor, false); // a plug-in that grows must not leave the screen
	}

	void setupFeeding()
	{
		// The panel listens to the strip's source device only. Older builds could hand the Listen output
		// over as the source; refuse that here, so a window can never show (or loop back) the wrong signal.
		if (!context.listenId.empty() && lstrcmpiW(context.sourceId.c_str(), context.listenId.c_str()) == 0)
			return;

		int in = (std::max)(1, effect->numInputs()), out = (std::max)(1, effect->numOutputs());
		inBuf.assign(in, std::vector<float>(kBlock, 0.0f));
		outBuf.assign(out, std::vector<float>(kBlock, 0.0f));
		for (auto& b : inBuf) inPtr.push_back(b.data());
		for (auto& b : outBuf) outPtr.push_back(b.data());
		QueryPerformanceCounter(&lastTick);
		canFeed = true;

		// Keep a capture open on the source even when the APO tap is used. A capture client keeps the
		// endpoint (and so the APO) running when the user is not listening; without it, turning Listen
		// off stops the stream and the plug-in's analyzer freezes.
		startCapture();

		// 1st choice: the tap the APO writes for this exact slot, i.e. what the previous slots produced.
		// The APO may not have processed a block yet, so keep probing while it is missing (see feed()).
		acquireTap();
	}

	// Opens a capture stream on the source device. It is both the fallback audio for the plug-in and the
	// stream that keeps the APO processing while the user does not listen to the strip.
	bool startCapture()
	{
		if (!canFeed)
			return false;
		if (captureActive)
			return true;
		if (context.sourceId.empty())
			return false;
		std::wstring ignored;
		if (!tap.start(context.sourceId, context.sourceIsCapture, ignored))
			return false; // no device / device busy: the panel still works, just without live audio
		interleaved.assign((size_t)kBlock * (std::max)(1u, tap.channels()), 0.0f);
		if (!safePrepare(effect.get(), (float)tap.sampleRate(), kBlock))
		{
			tap.stop();
			return false;
		}
		captureActive = true;
		feeding = true;
		lastTapData = GetTickCount64();
		return true;
	}

	// Tries to attach to the APO's slot tap. Returns true when the tap is ready to be read.
	bool acquireTap()
	{
		if (!levelTap.isOpen() && !levelTap.open())
			return false;
		int slot = levelTap.findSlot(libraryPath, utf8ToWide(slotKey));
		if (slot < 0)
			return false;
		LevelTap::Snapshot snap;
		if (!levelTap.read(slot, snap) || snap.sampleRate == 0)
			return false;
		if (!snap.live)
			return false; // the APO has the slot but nothing flows yet: wait for audio
		if (!safePrepare(effect.get(), (float)snap.sampleRate, kBlock))
			return false;
		tapSlot = slot;
		tapRate = snap.sampleRate;
		tapPos = 0;
		lastTapData = GetTickCount64();
		useTap = true;
		feeding = true;
		return true;
	}

	// True while the APO is still publishing blocks for the slot. Shared memory keeps the last heartbeat
	// and owner after a stream stops, so ask the reader (it tracks heartbeat movement over time).
	bool tapIsLive()
	{
		LevelTap::Snapshot snap;
		return tapSlot >= 0 && levelTap.read(tapSlot, snap) && snap.live;
	}

	// Pushes the slot's chained input through the plug-in (output discarded: the instance is only for its displays).
	void feedTap(double dt)
	{
		carry += (std::min)(dt, kMaxCatchUp) * (double)tapRate;
<<<<<<< HEAD
		if (carry < kMinBlock)
			return; // too little audio yet: keep it for the next slice (see kMinBlock)
		carry = (std::min)(carry, kMaxCatchUp * (double)tapRate); // never let a backlog pile up
=======
>>>>>>> 3ab0db3f16fa0927b177acc32ff7cb61f6ca58e1
		size_t want = (size_t)carry;
		carry -= (double)want;

		float left[kBlock], right[kBlock];
		const size_t srcCh = inBuf.size() > 1 ? 2 : 1;
		ULONGLONG tick = GetTickCount64();
		while (want > 0)
		{
			size_t n = (std::min)(want, (size_t)kBlock);
			unsigned got = levelTap.readTap(tapSlot, tapPos, left, right, (unsigned)n);
			if (got == 0)
			{
				// The APO has not published the next block yet. Only invent silence when the stream really
				// stopped (so the meters fall back then); otherwise wait for the data. Padding every slice
				// with zeros chopped the signal an analyzer sees into real/silence pieces at slice rate.
				if (tick - lastTapData < 250)
					return;
				std::fill(left, left + n, 0.0f);
				std::fill(right, right + n, 0.0f);
			}
			else
			{
				n = got; // process only what really arrived
				lastTapData = tick;
			}
			for (size_t c = 0; c < inBuf.size(); c++)
			{
				const float* src = (srcCh == 2 && c > 0) ? right : left;
				std::copy(src, src + n, inBuf[c].begin());
			}
			const bool replacing = effect->canReplacing();
			if (!replacing)
				for (auto& b : outBuf)
					std::fill(b.begin(), b.begin() + n, 0.0f);
			if (!safeProcess(effect.get(), inPtr.data(), outPtr.data(), (int)n, replacing))
			{
				feeding = false;
				useTap = false;
				return;
			}
			want -= n;
		}
	}

	// Pushes the audio that arrived since the last call through the plug-in. Runs on feedThread, never on the
	// window thread: a plug-in that is slow to process must not delay its own editor's paints.
	// The output is discarded: this instance only exists so that the plug-in's own meters and displays move.
	void feed()
	{
		if (!canFeed)
			return;
<<<<<<< HEAD
		// Nothing to show while the window is minimized: skip the work (an analyzer would repaint unseen).
		HWND wnd = hwnd.load();
		if (wnd && !IsWindowVisible(wnd))
			return;
=======
>>>>>>> 3ab0db3f16fa0927b177acc32ff7cb61f6ca58e1
		LARGE_INTEGER now, freq;
		QueryPerformanceCounter(&now);
		QueryPerformanceFrequency(&freq);
		double dt = (double)(now.QuadPart - lastTick.QuadPart) / (double)freq.QuadPart;
		lastTick = now;
		ULONGLONG tick = GetTickCount64();

		if (useTap)
		{
			// The APO stops publishing when the device stops streaming (for example when the user turns
			// Listen off and nothing else captures the device). Do not keep feeding stale silence: go back
			// to the capture stream, which also keeps the endpoint active.
			if (tick - lastTapProbe > 500)
			{
				lastTapProbe = tick;
				if (!tapIsLive())
				{
					useTap = false;
					startCapture();
				}
			}
			if (useTap)
			{
				feedTap(dt);
				return;
			}
		}

		// The APO tap is not usable (no stream, no LiveMonitor yet, ...): use the capture stream.
		// Try again now and then, and switch over as soon as the APO publishes the slot.
		if (tick - lastTapProbe > 1000)
		{
			lastTapProbe = tick;
			startCapture();
			if (acquireTap())
			{
				carry = 0.0;
				return;
			}
		}
		if (!feeding || !captureActive)
			return;
		carry += (std::min)(dt, kMaxCatchUp) * tap.sampleRate();
<<<<<<< HEAD
		if (carry < kMinBlock)
			return; // too little audio yet: keep it for the next slice (see kMinBlock)
		carry = (std::min)(carry, kMaxCatchUp * tap.sampleRate()); // never let a backlog pile up
=======
>>>>>>> 3ab0db3f16fa0927b177acc32ff7cb61f6ca58e1
		size_t want = (size_t)carry;
		carry -= (double)want;

		size_t avail = tap.available();
		if (avail > want + tap.sampleRate() / 5) // far behind: skip to keep the displays in sync with the sound
			tap.skip(avail - want);

		const unsigned srcCh = (std::max)(1u, tap.channels());
		while (want > 0)
		{
			size_t n = (std::min)(want, (size_t)kBlock);
			size_t got = tap.read(interleaved.data(), n);
			if (got == 0)
			{
				// Same as with the APO tap: no invented silence while audio is flowing, it would chop the
				// signal into real / silence pieces. Silence only once the stream has really gone quiet.
				if (tick - lastTapData < 250)
					return;
				std::fill(interleaved.begin(), interleaved.begin() + n * srcCh, 0.0f);
			}
			else
			{
				n = got; // process only what really arrived
				lastTapData = tick;
			}
			for (size_t c = 0; c < inBuf.size(); c++)
			{
				size_t sc = (std::min)(c, (size_t)srcCh - 1);
				for (size_t i = 0; i < n; i++)
					inBuf[c][i] = interleaved[i * srcCh + sc];
			}
			const bool replacing = effect->canReplacing();
			if (!replacing) // the old process() adds to its output buffers
				for (auto& b : outBuf)
					std::fill(b.begin(), b.begin() + n, 0.0f);
			if (!safeProcess(effect.get(), inPtr.data(), outPtr.data(), (int)n, replacing))
			{
				feeding = false; // the plug-in crashed while processing: stop feeding it
				return;
			}
			want -= n;
		}
	}

	void feedLoop()
	{
		// Display work only: stay below normal so the editor's paints and input always win.
		SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
		while (feedRun)
		{
			feed();
			pollState();
			Sleep(5); // feed() measures the elapsed time itself, so a coarse sleep only costs a little granularity
		}
	}

	void startFeeding()
	{
		if (feedRun)
			return;
		feedRun = true; // also when there is no source: the thread still reports the plug-in's state
		feedThread = std::thread([this]() { feedLoop(); });
	}

	void stopFeeding()
	{
		feedRun = false;
		if (feedThread.joinable())
			feedThread.join();
	}

<<<<<<< HEAD
	// True once the plug-in created its editor window inside ours (then our own background must stay untouched).
	bool hasEditorChild()
	{
		if (editorChild)
			return true;
		HWND wnd = hwnd.load();
		if (!wnd)
			return false;
		EnumChildWindows(wnd, &Panel::findEditorChild, reinterpret_cast<LPARAM>(&editorChild));
		return editorChild;
	}

	static BOOL CALLBACK findEditorChild(HWND child, LPARAM lp)
	{
		if (IsWindowVisible(child))
		{
			*reinterpret_cast<bool*>(lp) = true;
			return FALSE;
		}
		return TRUE;
	}

=======
>>>>>>> 3ab0db3f16fa0927b177acc32ff7cb61f6ca58e1
	// Window thread timer: the plug-in editor's idle callback. Many VST2 GUIs animate from here, so it must
	// never wait for audio processing.
	void poll()
	{
		if (effect)
			safeIdle(effect.get());
	}

	// Feeder thread: read the plug-in's state about once per second. Kept on the same thread as process(),
	// so a chunk read never overlaps the plug-in's processing.
	void pollState()
	{
		if (!effect)
			return;
		ULONGLONG tickNow = GetTickCount64();
		if (tickNow - lastStatePoll < 1000) // read the plug-in's state about once per second
			return;
		lastStatePoll = tickNow;
		PluginState now;
		now.liveMonitor = initial.liveMonitor;
		if (!safeRead(effect.get(), now.chunk, now.params))
			return;
		if (now.chunk != last.chunk || now.params != last.params)
		{
			last = now;
			if (onState)
				onState(stripId, slotKey, buildExtra(now));
		}
	}

	static LRESULT CALLBACK wndProc(HWND h, UINT msg, WPARAM wp, LPARAM lp)
	{
		Panel* self = reinterpret_cast<Panel*>(GetWindowLongPtrW(h, GWLP_USERDATA));
		switch (msg)
		{
		case WM_NCCREATE:
			SetWindowLongPtrW(h, GWLP_USERDATA, (LONG_PTR)reinterpret_cast<CREATESTRUCTW*>(lp)->lpCreateParams);
			break;
		case WM_ERASEBKGND:
			// The plug-in's editor covers the client area. Erasing it black first would flash behind every paint,
			// which on a repainting GUI (analyzers, meters) looks exactly like a stutter.
			if (self && self->hasEditorChild())
				return 1;
			break;
		case WM_TIMER:
			if (self)
				self->poll();
			return 0;
		case WM_CLOSE:
			DestroyWindow(h);
			return 0;
		case WM_DESTROY:
			KillTimer(h, 1);
			PostQuitMessage(0);
			return 0;
		}
		return DefWindowProcW(h, msg, wp, lp);
	}

	void run(std::promise<std::wstring>* ready)
	{
		OleInitialize(NULL); // plug-in GUIs expect an STA (drag and drop, ...)
		TimerResolutionScope timerResScope; // the editor's own animation timers must not be coalesced

		static std::once_flag once;
		std::call_once(once, []() {
			WNDCLASSW wc = {};
			wc.lpfnWndProc = wndProc;
			wc.hInstance = GetModuleHandleW(NULL);
			wc.hCursor = LoadCursorW(NULL, IDC_ARROW);
			wc.hbrBackground = (HBRUSH)GetStockObject(BLACK_BRUSH);
			wc.lpszClassName = kClassName;
			RegisterClassW(&wc);
		});

		std::shared_ptr<VSTPluginLibrary> library = VSTPluginLibrary::getInstance(libraryPath);
		int result = library->initialize();
		if (result < 0)
		{
			ready->set_value(libraryError(result));
			OleUninitialize();
			done = true;
			return;
		}

		effect.reset(new VSTPluginInstance(library, 1)); // process level 1 = with GUI / controller
		if (!effect->initialize())
		{
			effect.reset();
			ready->set_value(L"The plug-in crashed during initialization.");
			OleUninitialize();
			done = true;
			return;
		}
		effect->writeToEffect(initial.chunk, initial.params);
		last = initial;
		setupFeeding(); // processing has to be prepared before the plug-in creates its window

		DWORD style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
		HWND owner = (context.owner && IsWindow(context.owner)) ? context.owner : NULL; // owned windows stay in front of their owner
		HWND wnd = CreateWindowExW(0, kClassName, effect->getName().c_str(), style, CW_USEDEFAULT, CW_USEDEFAULT, 320, 120, owner, NULL, GetModuleHandleW(NULL), this);
		if (!wnd)
		{
			effect.reset();
			ready->set_value(L"The plug-in window could not be created.");
			OleUninitialize();
			done = true;
			return;
		}
		hwnd = wnd;

		short w = 320, h = 120;
		effect->startEditing(wnd, &w, &h);
		resizeClient(w, h);
		effect->setSizeWindowFunc([this](int cw, int ch) { resizeClient(cw, ch); });

		clampToMonitor(wnd, cursor, true); // next to the mouse cursor
		ShowWindow(wnd, SW_SHOWNORMAL);
		bringToFront(wnd); // also makes sure the window is really visible (see there) and in front of the Studio window
		SetTimer(wnd, 1, 15, NULL);
		ready->set_value(L"");
		startFeeding(); // after the editor exists and the reply is out: processing never races its creation

		MSG msg;
		while (GetMessageW(&msg, NULL, 0, 0) > 0)
		{
			TranslateMessage(&msg);
			safeDispatch(&msg);
		}

		// final state, then clean up
		stopFeeding(); // no process() once the window is gone
		PluginState now;
		now.liveMonitor = initial.liveMonitor;
		if (effect && safeRead(effect.get(), now.chunk, now.params) && (now.chunk != last.chunk || now.params != last.params) && onState)
			onState(stripId, slotKey, buildExtra(now));
		if (effect)
		{
			feeding = false;
			tap.stop();
			if (inBuf.size())
				safeStopProcessing(effect.get());
			effect->stopEditing();
			effect->setSizeWindowFunc(nullptr);
			effect.reset();
		}
		hwnd = NULL;
		OleUninitialize();
		done = true;
		if (onClosed)
			onClosed(stripId, slotKey);
	}
};

struct PluginPanels::Impl
{
	StateFn onState;
	ClosedFn onClosed;
	std::mutex mutex;
	std::map<std::pair<std::string, std::string>, std::shared_ptr<Panel>> panels;
};

PluginPanels::PluginPanels(StateFn onState, ClosedFn onClosed) : impl(new Impl)
{
	impl->onState = std::move(onState);
	impl->onClosed = std::move(onClosed);
}

PluginPanels::~PluginPanels()
{
	closeAll();
}

bool PluginPanels::open(const std::string& stripId, const std::string& slotKey, const std::wstring& library, const std::wstring& extra,
	const PanelContext& context, std::wstring& error)
{
	if (library.empty())
	{
		error = L"No plug-in file selected.";
		return false;
	}

	std::shared_ptr<Panel> panel;
	{
		std::lock_guard<std::mutex> lock(impl->mutex);
		auto key = std::make_pair(stripId, slotKey);
		auto it = impl->panels.find(key);
		if (it != impl->panels.end())
		{
			if (!it->second->done)
			{
				HWND h = it->second->hwnd.load();
				if (h)
					bringToFront(h);
				return true; // already open: just bring it to the front
			}
			if (it->second->thread.joinable())
				it->second->thread.join();
			impl->panels.erase(it);
		}
		panel = std::make_shared<Panel>();
		panel->stripId = stripId;
		panel->slotKey = slotKey;
		panel->context = context;
		GetCursorPos(&panel->cursor);
		panel->libraryPath = library;
		panel->initial = parseExtra(extra);
		panel->onState = impl->onState;
		panel->onClosed = impl->onClosed;
		impl->panels[key] = panel;
	}

	std::promise<std::wstring> ready;
	std::future<std::wstring> result = ready.get_future();
	panel->thread = std::thread([panel, &ready]() { panel->run(&ready); });
	error = result.get();
	return error.empty();
}

void PluginPanels::close(const std::string& stripId, const std::string& slotKey)
{
	std::shared_ptr<Panel> panel;
	{
		std::lock_guard<std::mutex> lock(impl->mutex);
		auto it = impl->panels.find(std::make_pair(stripId, slotKey));
		if (it == impl->panels.end())
			return;
		panel = it->second;
	}
	HWND h = panel->hwnd.load();
	if (h)
		PostMessageW(h, WM_CLOSE, 0, 0);
}

void PluginPanels::closeAll()
{
	std::vector<std::shared_ptr<Panel>> all;
	{
		std::lock_guard<std::mutex> lock(impl->mutex);
		for (auto& kv : impl->panels)
			all.push_back(kv.second);
		impl->panels.clear();
	}
	for (auto& p : all)
	{
		HWND h = p->hwnd.load();
		if (h)
			PostMessageW(h, WM_CLOSE, 0, 0);
		if (p->thread.joinable())
			p->thread.join();
	}
}
}
