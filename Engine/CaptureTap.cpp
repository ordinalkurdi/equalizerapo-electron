#include "stdafx.h"
#include <initguid.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <ksmedia.h>
#include <avrt.h>
#include <wrl/client.h>
#include <cstring>
#include "CaptureTap.h"

using Microsoft::WRL::ComPtr;

namespace eapo
{
namespace
{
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
}

CaptureTap::CaptureTap()
{
}

CaptureTap::~CaptureTap()
{
	stop();
}

bool CaptureTap::start(const std::wstring& id, bool capture, std::wstring& error)
{
	stop();
	deviceId = id;
	isCapture = capture;
	running = true;

	std::promise<std::wstring> ready;
	std::future<std::wstring> result = ready.get_future();
	thread = std::thread(&CaptureTap::loop, this, &ready);
	error = result.get();
	if (!error.empty())
	{
		stop();
		return false;
	}
	return true;
}

void CaptureTap::stop()
{
	running = false;
	if (thread.joinable())
		thread.join();
}

size_t CaptureTap::available() const
{
	return (size_t)(writePos.load(std::memory_order_acquire) - readPos.load(std::memory_order_relaxed));
}

size_t CaptureTap::read(float* dst, size_t frames)
{
	unsigned long long r = readPos.load(std::memory_order_relaxed);
	size_t n = (std::min)(frames, available());
	for (size_t i = 0; i < n; i++)
		std::memcpy(dst + i * channelCount, &ring[(size_t)((r + i) & (kRingFrames - 1)) * channelCount], channelCount * sizeof(float));
	readPos.store(r + n, std::memory_order_release);
	return n;
}

void CaptureTap::skip(size_t frames)
{
	size_t n = (std::min)(frames, available());
	readPos.store(readPos.load(std::memory_order_relaxed) + n, std::memory_order_release);
}

void CaptureTap::loop(std::promise<std::wstring>* ready)
{
	HRESULT coHr = CoInitializeEx(NULL, COINIT_MULTITHREADED);
	DWORD taskIndex = 0;
	HANDLE task = AvSetMmThreadCharacteristicsW(L"Audio", &taskIndex);

	ComPtr<IAudioClient> client;
	ComPtr<IAudioCaptureClient> capture;
	HANDLE event = CreateEventW(NULL, FALSE, FALSE, NULL);
	auto cleanup = [&]() {
		if (event) { CloseHandle(event); event = NULL; }
		if (task) AvRevertMmThreadCharacteristics(task);
		if (SUCCEEDED(coHr)) CoUninitialize();
	};
	auto fail = [&](const wchar_t* text) {
		ready->set_value(text);
		cleanup();
	};

	ComPtr<IMMDeviceEnumerator> enumerator;
	ComPtr<IMMDevice> device;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), NULL, CLSCTX_ALL, IID_PPV_ARGS(&enumerator))))
		return fail(L"Can't create the device enumerator");
	if (FAILED(enumerator->GetDevice(deviceId.c_str(), &device)))
		return fail(L"The device was not found");
	if (FAILED(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, NULL, (void**)client.GetAddressOf())))
		return fail(L"Can't open the device");

	CoMem format;
	if (FAILED(client->GetMixFormat(&format.p)) || format.p == nullptr || !isFloatFormat(format.p))
		return fail(L"The device does not use 32 bit float");
	channelCount = format.p->nChannels;
	rate = format.p->nSamplesPerSec;

	DWORD flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK | (isCapture ? 0 : AUDCLNT_STREAMFLAGS_LOOPBACK);
	if (FAILED(client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, format.p, NULL))
		|| FAILED(client->SetEventHandle(event))
		|| FAILED(client->GetService(IID_PPV_ARGS(&capture))))
		return fail(L"Can't record from the device");

	ring.assign((size_t)kRingFrames * channelCount, 0.0f);
	writePos = 0;
	readPos = 0;
	client->Start();
	ready->set_value(L"");

	while (running)
	{
		if (WaitForSingleObject(event, 100) != WAIT_OBJECT_0)
			continue;
		UINT32 packet = 0;
		while (running && SUCCEEDED(capture->GetNextPacketSize(&packet)) && packet > 0)
		{
			BYTE* data = nullptr;
			UINT32 frames = 0;
			DWORD bufferFlags = 0;
			if (FAILED(capture->GetBuffer(&data, &frames, &bufferFlags, NULL, NULL)))
				break;
			const bool silent = (bufferFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0;
			unsigned long long w = writePos.load(std::memory_order_relaxed);
			unsigned long long r = readPos.load(std::memory_order_acquire);
			if (kRingFrames - (w - r) >= frames)
			{
				for (UINT32 i = 0; i < frames; i++)
				{
					float* dst = &ring[(size_t)((w + i) & (kRingFrames - 1)) * channelCount];
					if (silent)
						std::memset(dst, 0, channelCount * sizeof(float));
					else
						std::memcpy(dst, reinterpret_cast<const float*>(data) + (size_t)i * channelCount, channelCount * sizeof(float));
				}
				writePos.store(w + frames, std::memory_order_release);
			}
			capture->ReleaseBuffer(frames);
		}
	}

	client->Stop();
	cleanup();
}
}
