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
	renderThread = std::thread(&ListenStream::renderLoop, this, &renderReady);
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

	ring.assign((size_t)kRingFrames * channels, 0.0f);
	writePos = 0;
	readPos = 0;
	readFrame = 0;
	frac = 0.0;
	primed = false;
	peak = 0.0f;
	targetFrames = (double)sampleRate * options.latencyMs / 1000.0;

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

			unsigned long long w = writePos.load(std::memory_order_relaxed);
			unsigned long long r = readPos.load(std::memory_order_acquire);
			if (kRingFrames - (w - r) >= frames)
			{
				for (UINT32 i = 0; i < frames; i++)
				{
					float* dst = &ring[(size_t)((w + i) & (kRingFrames - 1)) * channels];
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

	if (fill > kRingFrames * 0.75) // we fell far behind: jump to the present
	{
		readFrame = w - (unsigned long long)targetFrames;
		frac = 0.0;
		fill = targetFrames;
	}

	double err = (fill - targetFrames) / targetFrames;
	err = (std::max)(-1.0, (std::min)(1.0, err));
	const double ratio = 1.0 + err * 0.004;

	unsigned i = 0;
	for (; i < frames; i++)
	{
		if (w - readFrame < 2)
		{
			// the ring ran dry (nothing playing, or a glitch): silence until it has refilled
			primed = false;
			break;
		}

		const float* a = &ring[(size_t)(readFrame & (kRingFrames - 1)) * channels];
		const float* b = &ring[(size_t)((readFrame + 1) & (kRingFrames - 1)) * channels];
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

	readPos.store(readFrame, std::memory_order_release);
}
}
