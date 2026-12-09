// Records the signal of a device (a microphone, or the loopback of a playback device) into a ring buffer.
// Used to feed live audio into the plug-in of an open panel, so its meters / visualizers react to the sound.
#pragma once
#include <atomic>
#include <future>
#include <string>
#include <thread>
#include <vector>
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

namespace eapo
{
class CaptureTap
{
public:
	CaptureTap();
	~CaptureTap();

	bool start(const std::wstring& deviceId, bool isCapture, std::wstring& error);
	void stop();

	unsigned channels() const { return channelCount; }
	unsigned sampleRate() const { return rate; }

	// frames waiting in the ring (single consumer: the thread that calls read / skip)
	size_t available() const;
	// copies up to `frames` interleaved frames; returns how many were copied
	size_t read(float* dst, size_t frames);
	void skip(size_t frames);

private:
	void loop(std::promise<std::wstring>* ready);

	static constexpr unsigned kRingFrames = 1u << 15; // power of two

	std::wstring deviceId;
	bool isCapture = false;
	std::thread thread;
	std::atomic<bool> running{false};

	unsigned channelCount = 0;
	unsigned rate = 0;
	std::vector<float> ring;
	std::atomic<unsigned long long> writePos{0};
	std::atomic<unsigned long long> readPos{0};
};
}
