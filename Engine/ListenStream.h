// "Listen": plays the signal of a device on another output device, so it can be monitored.
//
//   source = a microphone (capture endpoint)           -> what applications record, i.e. including the APO effects
//   source = a playback device (loopback of the mix)   -> what is played to it, including the APO effects
//   target = any playback device (not the loopback source itself: that would feed back)
//
// The two devices run on different clocks, so the read speed is nudged slightly (linear interpolation)
// to keep the latency constant.
#pragma once

#include <atomic>
#include <future>
#include <memory>
#include <string>
#include <thread>
#include <vector>
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

namespace eapo
{
struct EndpointInfo
{
	std::wstring id;
	std::wstring name;
	bool capture = false;
};

// All active playback (capture == false) or recording (capture == true) endpoints. Call from a COM-initialized thread.
std::vector<EndpointInfo> listEndpoints(bool capture);

struct ListenOptions
{
	std::wstring sourceDeviceId;
	bool sourceIsCapture = false; // false: loopback of a playback device
	std::wstring targetDeviceId; // playback device to listen on
	unsigned latencyMs = 40;
};

// Every thread creates its own COM objects (MTA), so start()/stop() may be called from any thread.
class ListenStream
{
public:
	ListenStream();
	~ListenStream();

	bool start(const ListenOptions& options, std::wstring& error);
	void stop();
	bool isRunning() const { return running.load() && !lost.load(); }
	bool deviceLost() const { return lost.load(); } // one of the two devices was removed / changed

	// Peak (0..1) of the signal since the last call, for the level meter
	float takePeak() { return peak.exchange(0.0f); }

private:
	void captureLoop(std::promise<std::wstring>* ready);
	void renderLoop(std::promise<std::wstring>* ready);
	void fillRender(float* dst, unsigned frames);

	static constexpr unsigned kRingFrames = 1u << 15; // power of two

	ListenOptions options;
	std::thread captureThread;
	std::thread renderThread;
	std::atomic<bool> running{false};
	std::atomic<bool> lost{false};

	// format of the source (set by the capture thread before it reports ready)
	std::vector<unsigned char> formatBytes; // a copy of the WAVEFORMATEX(TENSIBLE)
	unsigned channels = 0;
	unsigned sampleRate = 0;
	unsigned renderBufferFrames = 0;
	double targetFrames = 0.0;

	// single producer (capture thread) / single consumer (render thread) ring of interleaved float frames
	std::vector<float> ring;
	std::atomic<unsigned long long> writePos{0};
	std::atomic<unsigned long long> readPos{0};

	// render side state (only touched by the render thread)
	unsigned long long readFrame = 0;
	double frac = 0.0;
	bool primed = false;

	std::atomic<float> peak{0.0f};
};
}
