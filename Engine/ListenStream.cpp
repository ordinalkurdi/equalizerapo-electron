#include "stdafx.h"
#include <initguid.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <ksmedia.h>
#include <avrt.h>
#include <wrl/client.h>
#include <cmath>
#include <cstring>
#include "ListenStream.h"
#include "AsioDriver.h"

using Microsoft::WRL::ComPtr;

namespace eapo
{
namespace
{
	std::wstring deviceFriendlyName(IMMDevice* device)
	{
		ComPtr<IPropertyStore> store;
		if (FAILED(device->OpenPropertyStore(STGM_READ, &store)))
			return L"";
		PROPVARIANT v;
		PropVariantInit(&v);
		std::wstring name;
		if (SUCCEEDED(store->GetValue(PKEY_Device_FriendlyName, &v)) && v.vt == VT_LPWSTR && v.pwszVal != NULL)
			name = v.pwszVal;
		PropVariantClear(&v);
		return name;
	}

	bool isFloatFormat(const WAVEFORMATEX* f)
	{
		if (f->wFormatTag == WAVE_FORMAT_IEEE_FLOAT)
			return true;
		if (f->wFormatTag == WAVE_FORMAT_EXTENSIBLE)
			return reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(f)->SubFormat == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;
		return false;
	}

	struct CoMem
	{
		WAVEFORMATEX* p = nullptr;
		~CoMem() { if (p) CoTaskMemFree(p); }
	};

	struct ComScope
	{
		ComScope() { hr = CoInitializeEx(NULL, COINIT_MULTITHREADED); }
		~ComScope() { if (SUCCEEDED(hr)) CoUninitialize(); }
		HRESULT hr;
	};

	struct MmThread
	{
		MmThread() { task = AvSetMmThreadCharacteristicsW(L"Pro Audio", &index); }
		~MmThread() { if (task) AvRevertMmThreadCharacteristics(task); }
		DWORD index = 0;
		HANDLE task = NULL;
	};

	bool isLostError(HRESULT hr)
	{
		return hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_RESOURCES_INVALIDATED || hr == AUDCLNT_E_SERVICE_NOT_RUNNING;
	}
}

std::vector<EndpointInfo> listEndpoints(bool capture)
{
	std::vector<EndpointInfo> result;
	ComPtr<IMMDeviceEnumerator> enumerator;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), NULL, CLSCTX_ALL, IID_PPV_ARGS(&enumerator))))
		return result;

	ComPtr<IMMDeviceCollection> collection;
	if (FAILED(enumerator->EnumAudioEndpoints(capture ? eCapture : eRender, DEVICE_STATE_ACTIVE, &collection)))
		return result;

	UINT count = 0;
	collection->GetCount(&count);
	for (UINT i = 0; i < count; i++)
	{
		ComPtr<IMMDevice> device;
		if (FAILED(collection->Item(i, &device)))
			continue;
		LPWSTR id = NULL;
		if (FAILED(device->GetId(&id)))
			continue;
		EndpointInfo info;
		info.id = id;
		info.name = deviceFriendlyName(device.Get());
		info.capture = capture;
		CoTaskMemFree(id);
		result.push_back(info);
	}
	return result;
}

std::vector<std::wstring> listAsioDriverNames()
{
	std::vector<std::wstring> names;
	for (const AsioDriverInfo& d : listAsioDrivers())
		names.push_back(d.name);
	return names;
}

namespace
{
	// ASIO callbacks carry no user pointer, and nearly all drivers allow one client only: one active stream.
	std::atomic<ListenStream*> g_asioOwner{nullptr};
}

// the callbacks are plain functions, so they get access through this friend
struct AsioCallbacks
{
	static void __cdecl bufferSwitch(long index, asio::ASIOBool)
	{
		ListenStream* s = g_asioOwner.load(std::memory_order_acquire);
		if (s)
			s->asioFill(index);
	}
	static void __cdecl sampleRateDidChange(asio::ASIOSampleRate)
	{
		ListenStream* s = g_asioOwner.load(std::memory_order_acquire);
		if (s)
			s->asioReset = true; // the rate we resample to is no longer right: reconnect
	}
	static long __cdecl message(long selector, long value, void*, double*)
	{
		ListenStream* s = g_asioOwner.load(std::memory_order_acquire);
		switch (selector)
		{
		case asio::kAsioSelectorSupported:
			return (value == asio::kAsioEngineVersion || value == asio::kAsioResetRequest || value == asio::kAsioResyncRequest ||
					   value == asio::kAsioLatenciesChanged)
				? 1
				: 0;
		case asio::kAsioEngineVersion:
			return 2;
		case asio::kAsioResetRequest:
		case asio::kAsioBufferSizeChange:
			if (s)
				s->asioReset = true; // handled by the ASIO thread, never inside the callback
			return 1;
		case asio::kAsioResyncRequest:
		case asio::kAsioLatenciesChanged:
			return 1;
		default: // kAsioSupportsTimeInfo / TimeCode: no, so only bufferSwitch() is called
			return 0;
		}
	}
	static void* __cdecl bufferSwitchTimeInfo(void*, long, asio::ASIOBool) { return nullptr; }
};

ListenStream::ListenStream()
{
}

ListenStream::~ListenStream()
{
	stop();
}

bool ListenStream::start(const ListenOptions& opts, std::wstring& error)
{
	stop();
	options = opts;
	lost = false;
	running = true;
	nominalRatio = 1.0;
	asioReset = false;

	// 1) source side: opens the microphone / the loopback of the playback device and reads its format
	std::promise<std::wstring> captureReady;
	std::future<std::wstring> captureResult = captureReady.get_future();
	captureThread = std::thread(&ListenStream::captureLoop, this, &captureReady);
	error = captureResult.get();
	if (!error.empty())
	{
		stop();
		return false;
	}

	// 2) target side: opens the output device with the same format
	std::promise<std::wstring> renderReady;
	std::future<std::wstring> renderResult = renderReady.get_future();
	if (options.asioDriver.empty())
		renderThread = std::thread(&ListenStream::renderLoop, this, &renderReady);
	else
		renderThread = std::thread(&ListenStream::asioLoop, this, &renderReady);
	error = renderResult.get();
	if (!error.empty())
	{
		stop();
		return false;
	}
	return true;
}

void ListenStream::stop()
{
	running = false;
	if (captureThread.joinable())
		captureThread.join();
	if (renderThread.joinable())
		renderThread.join();
}

void ListenStream::captureLoop(std::promise<std::wstring>* ready)
{
	ComScope com;
	MmThread mm;

	ComPtr<IAudioClient> client;
	ComPtr<IAudioCaptureClient> capture;
	HANDLE captureEvent = CreateEventW(NULL, FALSE, FALSE, NULL);
	auto fail = [&](const wchar_t* text) {
		if (captureEvent) { CloseHandle(captureEvent); captureEvent = NULL; }
		ready->set_value(text);
	};

	ComPtr<IMMDeviceEnumerator> enumerator;
	ComPtr<IMMDevice> device;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), NULL, CLSCTX_ALL, IID_PPV_ARGS(&enumerator))))
		return fail(L"Can't create the device enumerator");
	if (FAILED(enumerator->GetDevice(options.sourceDeviceId.c_str(), &device)))
		return fail(L"The source device was not found");
	if (FAILED(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, NULL, (void**)client.GetAddressOf())))
		return fail(L"Can't open the source device");

	CoMem format;
	if (FAILED(client->GetMixFormat(&format.p)) || format.p == nullptr)
		return fail(L"Can't read the format of the source device");
	if (!isFloatFormat(format.p))
		return fail(L"The source device does not use 32 bit float");

	channels = format.p->nChannels;
	sampleRate = format.p->nSamplesPerSec;
	formatBytes.assign((unsigned char*)format.p, (unsigned char*)format.p + sizeof(WAVEFORMATEX) + format.p->cbSize);

	DWORD flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | (options.sourceIsCapture ? 0 : AUDCLNT_STREAMFLAGS_LOOPBACK);
	if (FAILED(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, format.p, NULL))
		|| FAILED(client->SetEventHandle(captureEvent))
		|| FAILED(client->GetService(IID_PPV_ARGS(&capture))))
		return fail(options.sourceIsCapture ? L"Can't start recording from the microphone" : L"Can't start loopback capture on the playback device");

	targetFrames = (std::max)(1.0, (double)sampleRate * options.latencyMs / 1000.0);
	// The ring has to hold the target latency with plenty of headroom (the jump threshold is 3/4 of
	// the ring, overflow is only allowed to happen when several times the target is buffered). The
	// ASIO path chooses its target from the driver's block size later, so keep at least one second
	// of source audio; that covers even large ASIO buffers when resampling 192 kHz down to 48 kHz.
	double need = (std::max)(targetFrames * 4.0, (double)sampleRate);
	unsigned framesRing = kMinRingFrames;
	while ((double)framesRing < need && framesRing < (1u << 22))
		framesRing <<= 1;
	ringFrames = framesRing;
	ring.assign((size_t)ringFrames * channels, 0.0f);
	writePos = 0;
	readPos = 0;
	readFrame = 0;
	frac = 0.0;
	primed = false;
	peak = 0.0f;

	client->Start();
	ready->set_value(L"");

	while (running)
	{
		// a loopback source delivers nothing while nothing is played
		if (WaitForSingleObject(captureEvent, 100) != WAIT_OBJECT_0)
			continue;

		UINT32 packet = 0;
		HRESULT hr = S_OK;
		while (running && SUCCEEDED(hr = capture->GetNextPacketSize(&packet)) && packet > 0)
		{
			BYTE* data = nullptr;
			UINT32 frames = 0;
			DWORD bufferFlags = 0;
			if (FAILED(hr = capture->GetBuffer(&data, &frames, &bufferFlags, NULL, NULL)))
				break;

			const bool silent = (bufferFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
			const float* in = reinterpret_cast<const float*>(data);

			if (!silent)
			{
				float m = 0.0f;
				for (size_t k = 0, e = (size_t)frames * channels; k < e; k++)
					m = (std::max)(m, std::fabs(in[k]));
				if (m > peak.load(std::memory_order_relaxed))
					peak.store(m, std::memory_order_relaxed);
			}

			if (frames <= ringFrames)
			{
				unsigned long long w = writePos.load(std::memory_order_relaxed);
				unsigned long long r = readPos.load(std::memory_order_acquire);
				if (w - r + frames > ringFrames)
				{
					// Ring full (the render side fell behind): drop the oldest frames so the new
					// audio is kept and the latency stays bounded. fillRender sees the high fill
					// level and jumps forward to the target position.
					r = w + frames - ringFrames;
					readPos.store(r, std::memory_order_release);
				}
				for (UINT32 i = 0; i < frames; i++)
				{
					float* dst = &ring[(size_t)((w + i) & (ringFrames - 1)) * channels];
					if (silent)
						std::memset(dst, 0, channels * sizeof(float));
					else
						std::memcpy(dst, in + (size_t)i * channels, channels * sizeof(float));
				}
				writePos.store(w + frames, std::memory_order_release);
			}
			capture->ReleaseBuffer(frames);
		}
		if (FAILED(hr) && isLostError(hr))
		{
			lost = true;
			break;
		}
	}

	client->Stop();
	CloseHandle(captureEvent);
}

void ListenStream::renderLoop(std::promise<std::wstring>* ready)
{
	ComScope com;
	MmThread mm;

	ComPtr<IAudioClient> client;
	ComPtr<IAudioRenderClient> render;
	HANDLE renderEvent = CreateEventW(NULL, FALSE, FALSE, NULL);
	auto fail = [&](const wchar_t* text) {
		if (renderEvent) { CloseHandle(renderEvent); renderEvent = NULL; }
		ready->set_value(text);
	};

	ComPtr<IMMDeviceEnumerator> enumerator;
	ComPtr<IMMDevice> device;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), NULL, CLSCTX_ALL, IID_PPV_ARGS(&enumerator))))
		return fail(L"Can't create the device enumerator");
	if (FAILED(enumerator->GetDevice(options.targetDeviceId.c_str(), &device)))
		return fail(L"The output device was not found");
	if (FAILED(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, NULL, (void**)client.GetAddressOf())))
		return fail(L"Can't open the output device");

	// Windows converts rate / format of our stream if the output device uses a different one
	REFERENCE_TIME bufferDuration = (REFERENCE_TIME)options.latencyMs * 10000 / 2;
	if (FAILED(client->Initialize(AUDCLNT_SHAREMODE_SHARED,
			AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
			bufferDuration, 0, reinterpret_cast<WAVEFORMATEX*>(formatBytes.data()), NULL))
		|| FAILED(client->SetEventHandle(renderEvent))
		|| FAILED(client->GetBufferSize(&renderBufferFrames))
		|| FAILED(client->GetService(IID_PPV_ARGS(&render))))
		return fail(L"Can't start playing on the output device");

	client->Start();
	ready->set_value(L"");

	while (running)
	{
		if (WaitForSingleObject(renderEvent, 200) != WAIT_OBJECT_0)
			continue;

		UINT32 padding = 0;
		HRESULT hr = client->GetCurrentPadding(&padding);
		if (FAILED(hr))
		{
			if (isLostError(hr))
			{
				lost = true;
				break;
			}
			continue;
		}
		if (padding >= renderBufferFrames)
			continue;

		UINT32 frames = renderBufferFrames - padding;
		BYTE* dst = nullptr;
		hr = render->GetBuffer(frames, &dst);
		if (FAILED(hr))
		{
			if (isLostError(hr))
			{
				lost = true;
				break;
			}
			continue;
		}
		fillRender((float*)dst, frames);
		render->ReleaseBuffer(frames, 0);
	}

	client->Stop();
	CloseHandle(renderEvent);
}

// ASIO output. Every call into the driver happens on this one thread: most drivers are apartment threaded and
// expect a message pump, so it is an STA thread that pumps messages while the stream runs. The driver calls
// bufferSwitch() on its own audio thread, which pulls from the same ring as the WASAPI render loop.
void ListenStream::asioLoop(std::promise<std::wstring>* ready)
{
	struct StaScope
	{
		StaScope() { hr = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED); }
		~StaScope() { if (SUCCEEDED(hr)) CoUninitialize(); }
		HRESULT hr;
	} com;

	bool reported = false;
	auto fail = [&](const std::wstring& text) {
		if (!reported)
			ready->set_value(text);
		reported = true;
	};

	// only one stream can own the driver callbacks
	ListenStream* expected = nullptr;
	if (!g_asioOwner.compare_exchange_strong(expected, this))
		return fail(L"An ASIO driver is already in use by another strip. Stop that Listen first.");

	asio::IASIO* drv = nullptr;
	bool buffersCreated = false;
	bool started = false;

	auto cleanup = [&]() {
		if (drv)
		{
			if (started)
				drv->stop();
			if (buffersCreated)
				drv->disposeBuffers();
		}
		g_asioOwner.store(nullptr, std::memory_order_release); // no callback can arrive any more
		if (drv)
			drv->Release();
		drv = nullptr;
		asioDriverPtr = nullptr;
	};

	CLSID clsid{};
	bool found = false;
	for (const AsioDriverInfo& d : listAsioDrivers())
		if (_wcsicmp(d.name.c_str(), options.asioDriver.c_str()) == 0)
		{
			clsid = d.clsid;
			found = true;
			break;
		}
	if (!found)
	{
		cleanup();
		return fail(L"The ASIO driver \"" + options.asioDriver + L"\" is not installed (or not for this 32/64 bit version).");
	}

	// the CLSID of an ASIO driver doubles as its interface id
	if (FAILED(CoCreateInstance(clsid, NULL, CLSCTX_INPROC_SERVER, clsid, (void**)&drv)) || !drv)
	{
		cleanup();
		return fail(L"Can't load the ASIO driver \"" + options.asioDriver + L"\".");
	}
	if (!drv->init(GetDesktopWindow()))
	{
		char text[128] = {};
		drv->getErrorMessage(text);
		std::wstring msg = L"The ASIO driver \"" + options.asioDriver + L"\" could not start";
		if (text[0])
		{
			wchar_t wide[160] = {};
			MultiByteToWideChar(CP_ACP, 0, text, -1, wide, 159);
			msg += L": " + std::wstring(wide);
		}
		else
			msg += L" (is its device connected / not used by another program?).";
		cleanup();
		return fail(msg);
	}

	long inCh = 0, outCh = 0;
	if (drv->getChannels(&inCh, &outCh) != asio::ASE_OK || outCh < 1)
	{
		cleanup();
		return fail(L"The ASIO driver has no output channels.");
	}

	// follow the rate of the source if the driver can run at it, otherwise resample to the driver's rate
	asio::ASIOSampleRate rate = 0;
	drv->getSampleRate(&rate);
	if (std::fabs(rate - (double)sampleRate) > 0.5 && drv->canSampleRate((asio::ASIOSampleRate)sampleRate) == asio::ASE_OK)
	{
		drv->setSampleRate((asio::ASIOSampleRate)sampleRate);
		drv->getSampleRate(&rate);
	}
	if (rate < 8000.0)
	{
		cleanup();
		return fail(L"The ASIO driver reports no valid sample rate.");
	}

	long minSize = 0, maxSize = 0, preferred = 0, granularity = 0;
	if (drv->getBufferSize(&minSize, &maxSize, &preferred, &granularity) != asio::ASE_OK || preferred < 1)
	{
		cleanup();
		return fail(L"Can't read the buffer size of the ASIO driver.");
	}

	// a mono source is played on both of the first two outputs
	asioChannels = (unsigned)(std::min)((long)(std::max)(channels, 2u), outCh);
	asioBufferInfos.assign(sizeof(asio::ASIOBufferInfo) * asioChannels, 0);
	asio::ASIOBufferInfo* infos = reinterpret_cast<asio::ASIOBufferInfo*>(asioBufferInfos.data());
	asioTypes.assign(asioChannels, 0);
	for (unsigned i = 0; i < asioChannels; i++)
	{
		infos[i].isInput = asio::ASIOFalse;
		infos[i].channelNum = (long)i;
		asio::ASIOChannelInfo ci = {};
		ci.channel = (long)i;
		ci.isInput = asio::ASIOFalse;
		if (drv->getChannelInfo(&ci) != asio::ASE_OK || !asio::isSupportedSampleType(ci.type))
		{
			cleanup();
			return fail(L"The ASIO driver uses a sample format this program can't play (sample type " + std::to_wstring(ci.type) + L").");
		}
		asioTypes[i] = ci.type;
	}

	static asio::ASIOCallbacks callbacks;
	callbacks.bufferSwitch = &AsioCallbacks::bufferSwitch;
	callbacks.sampleRateDidChange = &AsioCallbacks::sampleRateDidChange;
	callbacks.asioMessage = &AsioCallbacks::message;
	callbacks.bufferSwitchTimeInfo = &AsioCallbacks::bufferSwitchTimeInfo;

	// State the callbacks read: set before the driver can call us.
	asioBufferFrames = (unsigned)preferred;
	asioScratch.assign((size_t)asioBufferFrames * channels, 0.0f);
	nominalRatio = (double)sampleRate / rate;
	// An ASIO callback pulls a whole buffer at once, so keep at least three buffers in the ring.
	// The target has to stay well below the ring's jump threshold (3/4 of the ring).
	targetFrames = (std::max)((double)sampleRate * options.latencyMs / 1000.0, 3.0 * asioBufferFrames * nominalRatio);
	if (ringFrames > 0)
		targetFrames = (std::min)(targetFrames, (double)ringFrames * 0.5);
	primed = false;
	asioDriverPtr = drv;
	g_asioOwner.store(this, std::memory_order_release);

	if (drv->createBuffers(infos, (long)asioChannels, preferred, &callbacks) != asio::ASE_OK)
	{
		cleanup();
		return fail(L"The ASIO driver refused to create its buffers (is it in use by another program?).");
	}
	buffersCreated = true;
	asioOutputReady = drv->outputReady() == asio::ASE_OK;

	if (drv->start() != asio::ASE_OK)
	{
		cleanup();
		return fail(L"The ASIO driver could not start streaming.");
	}
	started = true;
	fail(L""); // ready

	while (running && !asioReset)
	{
		MsgWaitForMultipleObjects(0, NULL, FALSE, 50, QS_ALLINPUT);
		MSG msg;
		while (PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE))
		{
			TranslateMessage(&msg);
			DispatchMessageW(&msg);
		}
	}
	if (asioReset && running)
		lost = true; // the driver asked for a reset (device unplugged / settings changed): the app reconnects

	cleanup();
}

// One ASIO block: pulls output-rate frames from the ring and writes them to the driver's buffers.
void ListenStream::asioFill(long bufferIndex)
{
	if (bufferIndex < 0 || bufferIndex > 1 || asioScratch.empty())
		return;

	fillRender(asioScratch.data(), asioBufferFrames);

	asio::ASIOBufferInfo* infos = reinterpret_cast<asio::ASIOBufferInfo*>(asioBufferInfos.data());
	for (unsigned ch = 0; ch < asioChannels; ch++)
	{
		const unsigned src = ch < channels ? ch : 0; // mono: both outputs get channel 0
		asio::convertToAsio(asioScratch.data() + src, channels, infos[ch].buffers[bufferIndex], asioTypes[ch], asioBufferFrames);
	}

	if (asioOutputReady && asioDriverPtr)
		static_cast<asio::IASIO*>(asioDriverPtr)->outputReady();
}

// Pulls frames from the ring. The two devices run on different clocks, so the read speed is nudged by up to
// +-0.4 % depending on the ring fill level (linear interpolation) to keep the latency constant.
void ListenStream::fillRender(float* dst, unsigned frames)
{
	const unsigned long long w = writePos.load(std::memory_order_acquire);

	double fill = (double)(w - readFrame) - frac;
	if (!primed)
	{
		if (fill >= targetFrames)
			primed = true;
		else
		{
			std::memset(dst, 0, (size_t)frames * channels * sizeof(float));
			return;
		}
	}

	if (fill > (double)ringFrames * 0.75) // we fell far behind: jump to the present
	{
		readFrame = w - (unsigned long long)targetFrames;
		frac = 0.0;
		fill = targetFrames;
	}

	double err = (fill - targetFrames) / targetFrames;
	err = (std::max)(-1.0, (std::min)(1.0, err));
	const double ratio = nominalRatio * (1.0 + err * 0.004);

	unsigned i = 0;
	for (; i < frames; i++)
	{
		if (w - readFrame < 2)
		{
			// the ring ran dry (nothing playing, or a glitch): silence until it has refilled
			primed = false;
			break;
		}

		const float* a = &ring[(size_t)(readFrame & (ringFrames - 1)) * channels];
		const float* b = &ring[(size_t)((readFrame + 1) & (ringFrames - 1)) * channels];
		for (unsigned c = 0; c < channels; c++)
			dst[(size_t)i * channels + c] = a[c] + (b[c] - a[c]) * (float)frac;

		frac += ratio;
		while (frac >= 1.0)
		{
			frac -= 1.0;
			readFrame++;
		}
	}
	if (i < frames)
		std::memset(dst + (size_t)i * channels, 0, (size_t)(frames - i) * channels * sizeof(float));

	// listen volume: linear ramp from the previous gain to the current one over this block
	const float targetGain = volume.load(std::memory_order_relaxed);
	if (targetGain != 1.0f || gainNow != 1.0f)
	{
		const float step = (targetGain - gainNow) / (float)frames;
		float g = gainNow;
		for (unsigned k = 0; k < frames; k++)
		{
			g += step;
			for (unsigned c = 0; c < channels; c++)
				dst[(size_t)k * channels + c] *= g;
		}
		gainNow = targetGain;
	}

	readPos.store(readFrame, std::memory_order_release);
}
}
