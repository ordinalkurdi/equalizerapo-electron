#pragma once
#include "IFilter.h"
#include "IFilterFactory.h"
#include <rnnoise.h>
#include <string>
#include <vector>

// Built-in noise suppression (RNNoise). Config line: "RNNoise: <voice threshold %> <grace ms>"
#pragma AVRT_VTABLES_BEGIN
class RNNoiseFilter : public IFilter
{
public:
	RNNoiseFilter(float threshold, float graceMs) : threshold(threshold), graceMs(graceMs) {}
	virtual ~RNNoiseFilter() { release(); }
	bool getInPlace() override { return true; }
	std::vector<std::wstring> initialize(float sampleRate, unsigned maxFrameCount, std::vector<std::wstring> channelNames) override;
	void process(double** output, double** input, unsigned frameCount) override;

private:
	static const unsigned FRAME = 480; // RNNoise works on 10 ms at 48 kHz
	struct Channel
	{
		DenoiseState* state;
		float pending[FRAME], ready[FRAME];
		unsigned pos, hold;
		float gain;
	};
	void release();
	const float threshold, graceMs;
	std::vector<Channel> channels;
	bool active = false;
};
#pragma AVRT_VTABLES_END

class RNNoiseFilterFactory : public IFilterFactory
{
public:
	std::vector<IFilter*> createFilter(const std::wstring& configPath, std::wstring& command, std::wstring& parameters) override;
};
