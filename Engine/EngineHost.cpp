// eapo-engine.exe: the native part of Equalizer APO Studio (Electron).
//
// Protocol (UTF-8, one message per line):
//   request   <id> TAB <command> [TAB <argument>]...
//   response  {"id":<id>,"ok":true,...}   or   {"id":<id>,"ok":false,"error":"..."}
//   events    {"event":"levels","v":{"<stripId>":0.42,...}}   every 50 ms while something is being listened to
//             {"event":"lost","stripId":"..."}                 a device of that listen stream was removed / changed
//             {"event":"panel","stripId":"..","slot":"<slotKey>","extra":"ChunkData \"..\""}   plug-in parameters changed in its window
//             {"event":"panelClosed","stripId":"..","slot":"<slotKey>"}
//
// Commands
//   devices                                   playback + recording endpoints
//   apostatus <endpointId>                    is the Equalizer APO installed on this device? -> registered, installed, configPath
//   apoinstall <endpointId> <configDir>       install the APO on the device (UAC prompt), config folder = configDir
//   apouninstall <endpointId>                 remove it again (UAC prompt)
//   asiodrivers                               installed ASIO drivers -> drivers:["name",...]
//   listen <stripId> <sourceId> <sourceIsCapture 0|1> <targetId> [<latencyMs> [<backend wasapi|asio>]]
//                                             play the (APO processed) signal of a device on another output.
//                                             backend asio: targetId is the name of an ASIO driver and the signal is
//                                             played directly on its outputs (latencyMs 0 = default 40)
//   listenvolume <stripId> <gain>             linear gain of the listen stream (1 = unchanged, 0 = mute); live, no restart
//   unlisten <stripId>
//   panel <stripId> <slotKey> <library> <extra> <ownerHwnd> <sourceId> <sourceIsCapture 0|1> <listenId>
//                                             open the window of a VST plug-in (extra = options after Library "...").
//                                             It is owned by ownerHwnd, opens at the mouse cursor and gets the live audio of
//                                             sourceId, so the plug-in's meters react.
//   closepanel <stripId> <slotKey>
//   quit
#include "stdafx.h"
#include <atomic>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <timeapi.h>
#pragma comment(lib, "winmm.lib")
#include <vector>
#include <fcntl.h>
#include <io.h>
#include "ListenStream.h"
#include "ApoSupport.h"
#include "PluginPanel.h"

using eapo::ListenStream;

namespace
{
std::mutex outMutex;

std::string toUtf8(const std::wstring& w)
{
	if (w.empty())
		return "";
	int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), NULL, 0, NULL, NULL);
	std::string s(n, '\0');
	WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), &s[0], n, NULL, NULL);
	return s;
}

std::wstring fromUtf8(const std::string& s)
{
	if (s.empty())
		return L"";
	int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), NULL, 0);
	std::wstring w(n, L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], n);
	return w;
}

std::string jsonString(const std::string& s)
{
	std::string o = "\"";
	for (unsigned char c : s)
	{
		switch (c)
		{
		case '"': o += "\\\""; break;
		case '\\': o += "\\\\"; break;
		case '\n': o += "\\n"; break;
		case '\r': o += "\\r"; break;
		case '\t': o += "\\t"; break;
		default:
			if (c < 0x20)
			{
				char buf[8];
				snprintf(buf, sizeof(buf), "\\u%04x", c);
				o += buf;
			}
			else
				o += (char)c;
		}
	}
	return o + "\"";
}

void emit(const std::string& line)
{
	std::lock_guard<std::mutex> lock(outMutex);
	fwrite(line.data(), 1, line.size(), stdout);
	fputc('\n', stdout);
	fflush(stdout);
}

void reply(int id, bool ok, const std::string& rest)
{
	std::string s = "{\"id\":" + std::to_string(id) + ",\"ok\":" + (ok ? "true" : "false");
	if (!rest.empty())
		s += "," + rest;
	emit(s + "}");
}

void fail(int id, const std::string& error)
{
	reply(id, false, "\"error\":" + jsonString(error));
}

struct Running
{
	std::unique_ptr<ListenStream> stream;
	bool lostReported = false;
};

std::mutex streamsMutex;
std::map<std::string, Running> streams;
std::atomic<bool> quitting{false};
std::unique_ptr<eapo::PluginPanels> panels;

void levelLoop()
{
	while (!quitting)
	{
		std::this_thread::sleep_for(std::chrono::milliseconds(50));
		std::string levels;
		std::vector<std::string> lost;
		{
			std::lock_guard<std::mutex> lock(streamsMutex);
			for (auto& kv : streams)
			{
				char buf[32];
				snprintf(buf, sizeof(buf), "%.3f", kv.second.stream->takePeak());
				levels += (levels.empty() ? "" : ",") + jsonString(kv.first) + ":" + buf;
				if (kv.second.stream->deviceLost() && !kv.second.lostReported)
				{
					kv.second.lostReported = true;
					lost.push_back(kv.first);
				}
			}
		}
		if (!levels.empty())
			emit("{\"event\":\"levels\",\"v\":{" + levels + "}}");
		for (const std::string& id : lost)
			emit("{\"event\":\"lost\",\"stripId\":" + jsonString(id) + "}");
	}
}

std::vector<std::string> split(const std::string& line)
{
	std::vector<std::string> parts;
	std::string cur;
	for (char c : line)
	{
		if (c == '\t')
		{
			parts.push_back(cur);
			cur.clear();
		}
		else if (c != '\r')
			cur += c;
	}
	parts.push_back(cur);
	return parts;
}

void stopListening(const std::string& stripId)
{
	std::unique_ptr<ListenStream> old;
	{
		std::lock_guard<std::mutex> lock(streamsMutex);
		auto it = streams.find(stripId);
		if (it != streams.end())
		{
			old = std::move(it->second.stream);
			streams.erase(it);
		}
	}
	old.reset(); // stops the threads outside of the lock
}

void handle(const std::vector<std::string>& p)
{
	if (p.size() < 2)
		return;
	int id = atoi(p[0].c_str());
	const std::string& cmd = p[1];

	if (cmd == "devices")
	{
		std::string list;
		for (bool capture : {false, true})
			for (const eapo::EndpointInfo& e : eapo::listEndpoints(capture))
				list += (list.empty() ? "" : ",") + std::string("{\"id\":") + jsonString(toUtf8(e.id)) + ",\"name\":" + jsonString(toUtf8(e.name)) +
					",\"kind\":" + (e.capture ? "\"input\"" : "\"output\"") + "}";
		reply(id, true, "\"devices\":[" + list + "]");
	}
	else if (cmd == "asiodrivers")
	{
		std::string list;
		for (const std::wstring& name : eapo::listAsioDriverNames())
			list += (list.empty() ? "" : ",") + jsonString(toUtf8(name));
		reply(id, true, "\"drivers\":[" + list + "]");
	}
	else if (cmd == "apostatus" && p.size() >= 3)
	{
		eapo::ApoStatus st = eapo::apoStatus(fromUtf8(p[2]));
		reply(id, true,
			std::string("\"registered\":") +
			(st.registered ? "true" : "false") +
			",\"audioDgOk\":" +
			(st.audioDgOk ? "true" : "false") +
			",\"installed\":" +
			(st.installed ? "true" : "false") +
			",\"needsRepair\":" +
			(st.needsRepair ? "true" : "false") +
			",\"configPath\":" +
			jsonString(toUtf8(st.configPath)));
	}
	else if ((cmd == "apoinstall" && p.size() >= 4) || (cmd == "apouninstall" && p.size() >= 3))
	{
		std::wstring args = L"--apo " + std::wstring(cmd == "apoinstall" ? L"install" : L"uninstall") + L" \"" + fromUtf8(p[2]) + L"\"";
		if (cmd == "apoinstall")
			args += L" \"" + fromUtf8(p[3]) + L"\"";
		int code = eapo::apoRunElevated(args);
		switch (code)
		{
		case 0: reply(id, true, ""); break;
		case -1: fail(id, "Administrator permission is needed to install the effect and was not granted."); break;
		case 2: fail(id, "EqualizerAPO.dll could not be registered (is it next to eapo-engine.exe?)."); break;
		case 4: fail(id, "The device was not found."); break;
		case 5: fail(id, "Windows does not load the effect on this device in any install mode.");  break;
		case 6: fail(id, "The device could not be opened for testing. Close apps that use it exclusively and check microphone privacy settings."); break;
		default: fail(id, "Installing the effect failed (code " + std::to_string(code) + ")."); break;
		}
	}
	else if (cmd == "listen" && p.size() >= 6)
	{
		const std::string& stripId = p[2];
		stopListening(stripId); // restart cleanly

		eapo::ListenOptions o;
		o.sourceDeviceId = fromUtf8(p[3]);
		o.sourceIsCapture = p[4] == "1";
		const bool useAsio = p.size() >= 8 && p[7] == "asio";
		if (useAsio)
			o.asioDriver = fromUtf8(p[5]);
		else
			o.targetDeviceId = fromUtf8(p[5]);
		if (!useAsio && !o.sourceIsCapture && o.sourceDeviceId == o.targetDeviceId)
		{
			fail(id, "Choose a different output than the device itself (that would feed back).");
			return;
		}
		if (p.size() >= 7 && atoi(p[6].c_str()) > 0)
			o.latencyMs = (unsigned)(std::min)(500, (std::max)(10, atoi(p[6].c_str())));

		Running r;
		r.stream.reset(new ListenStream());
		std::wstring error;
		if (!r.stream->start(o, error))
		{
			fail(id, toUtf8(error));
			return;
		}
		{
			std::lock_guard<std::mutex> lock(streamsMutex);
			streams[stripId] = std::move(r);
		}
		reply(id, true, "");
	}
	else if (cmd == "listenvolume" && p.size() >= 4)
	{
		{
			std::lock_guard<std::mutex> lock(streamsMutex);
			auto it = streams.find(p[2]);
			if (it != streams.end())
				it->second.stream->setVolume((float)atof(p[3].c_str()));
		}
		reply(id, true, "");
	}
	else if (cmd == "unlisten" && p.size() >= 3)
	{
		stopListening(p[2]);
		reply(id, true, "");
	}
	else if (cmd == "panel" && p.size() >= 5)
	{
		eapo::PanelContext ctx;
		if (p.size() >= 7 && !p[6].empty())
			ctx.owner = (HWND)(UINT_PTR)_strtoui64(p[6].c_str(), NULL, 10);
		if (p.size() >= 8)
			ctx.sourceId = fromUtf8(p[7]);
		ctx.sourceIsCapture = p.size() >= 9 && p[8] == "1";
		if (p.size() >= 10)
			ctx.listenId = fromUtf8(p[9]); // only to recognise and refuse it, never to feed the panel
		std::wstring error;
		if (panels->open(p[2], p[3], fromUtf8(p[4]), p.size() >= 6 ? fromUtf8(p[5]) : L"", ctx, error))
			reply(id, true, "");
		else
			fail(id, toUtf8(error));
	}
	else if (cmd == "closepanel" && p.size() >= 4)
	{
		panels->close(p[2], p[3]);
		reply(id, true, "");
	}
	else if (cmd == "quit")
	{
		quitting = true;
		reply(id, true, "");
	}
	else
		fail(id, "unknown command: " + cmd);
}
}

int wmain(int argc, wchar_t** argv)
{
	if (argc >= 2 && std::wstring(argv[1]) == L"--apo")
		return eapo::apoHelperMain(argc, argv); // elevated one-shot: install / uninstall the APO on a device

	// Per-monitor DPI awareness: without it Windows virtualizes the cursor position and the monitor rectangles, so a panel
	// would open at the wrong place on scaled / mixed-DPI displays and plug-in GUIs would be blurry.
	if (HMODULE user32 = GetModuleHandleW(L"user32.dll"))
	{
		using SetCtxFn = BOOL(WINAPI*)(HANDLE);
		if (SetCtxFn fn = reinterpret_cast<SetCtxFn>(GetProcAddress(user32, "SetProcessDpiAwarenessContext")))
			fn((HANDLE)-4); // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
	}

	// Plug-in editors animate with ordinary Windows timers, which tick every ~15 ms or worse unless the
	// process asks for 1 ms. Windows 11 also ignores that request for background processes unless told not to.
	PROCESS_POWER_THROTTLING_STATE throttling = {};
	throttling.Version = PROCESS_POWER_THROTTLING_CURRENT_VERSION;
	throttling.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED | 0x4; // 0x4 = ignore timer resolution
	throttling.StateMask = 0; // both off
	if (!SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &throttling, sizeof(throttling)))
	{
		throttling.ControlMask = PROCESS_POWER_THROTTLING_EXECUTION_SPEED; // older Windows does not know 0x4
		SetProcessInformation(GetCurrentProcess(), ProcessPowerThrottling, &throttling, sizeof(throttling));
	}
	timeBeginPeriod(1);
	CoInitializeEx(NULL, COINIT_MULTITHREADED);
	_setmode(_fileno(stdout), _O_BINARY); // no CRLF translation: the protocol is LF terminated

	panels.reset(new eapo::PluginPanels(
		[](const std::string& stripId, const std::string& slotKey, const std::wstring& extra) {
			emit("{\"event\":\"panel\",\"stripId\":" + jsonString(stripId) + ",\"slot\":" + jsonString(slotKey) + ",\"extra\":" + jsonString(toUtf8(extra)) + "}");
		},
		[](const std::string& stripId, const std::string& slotKey) {
			emit("{\"event\":\"panelClosed\",\"stripId\":" + jsonString(stripId) + ",\"slot\":" + jsonString(slotKey) + "}");
		}));

	std::thread levels(levelLoop);
	std::string line;
	while (!quitting && std::getline(std::cin, line))
		handle(split(line));

	quitting = true;
	panels->closeAll();
	levels.join();
	{
		std::lock_guard<std::mutex> lock(streamsMutex);
		streams.clear(); // stops all streams
	}
	CoUninitialize();
	return 0;
}
