#include "stdafx.h"
#include "helpers/LogHelper.h"
#include "helpers/MemoryHelper.h"
#include "RNNoiseFilter.h"

using namespace std;

void RNNoiseFilter::release()
{
	for (Channel& c : channels)
		if (c.state != NULL)
			rnnoise_destroy(c.state);
	channels.clear();
}

vector<wstring> RNNoiseFilter::initialize(float sampleRate, unsigned maxFrameCount, vector<wstring> channelNames)
{
	release();
	active = sampleRate == 48000.0f;
	if (!active)
		LogF(L"RNNoise needs 48000 Hz, but the device runs at %.0f Hz; audio passes unchanged.", sampleRate);
	else
	{
		channels.resize(channelNames.size(), Channel());
		for (Channel& c : channels)
			c.state = rnnoise_create(NULL);
	}
	return channelNames;
}

#pragma AVRT_CODE_BEGIN
void RNNoiseFilter::process(double** output, double** input, unsigned frameCount)
{
	for (size_t i = 0; i < channels.size(); i++)
	{
		Channel& c = channels[i];
		for (unsigned f = 0; f < frameCount; f++)
		{
			const float in = (float)(input[i][f] * 32768.0); // RNNoise expects 16 bit range
			output[i][f] = c.ready[c.pos] / 32768.0;
			c.pending[c.pos] = in;
			if (++c.pos < FRAME)
				continue;
			c.pos = 0;
			const float voice = rnnoise_process_frame(c.state, c.ready, c.pending);
			// keep the gate open for the grace period after the last voice frame
			if (voice * 100.0f >= threshold)
				c.hold = (unsigned)(graceMs / 10.0f) + 1;
			const float target = threshold <= 0 || c.hold > 0 ? 1.0f : 0.0f;
			if (c.hold > 0)
				c.hold--;
			const float step = (target - c.gain) / FRAME; // ramp, so the gate does not click
			for (unsigned k = 0; k < FRAME; k++)
				c.ready[k] *= c.gain + step * (k + 1);
			c.gain = target;
		}
	}
	// at other sample rates: in place, so the audio is already in the output
}
#pragma AVRT_CODE_END

vector<IFilter*> RNNoiseFilterFactory::createFilter(const wstring& configPath, wstring& command, wstring& parameters)
{
	if (command != L"RNNoise")
		return vector<IFilter*>();
	float threshold = 50, graceMs = 200;
	swscanf_s(parameters.c_str(), L"%f %f", &threshold, &graceMs);
	void* mem = MemoryHelper::alloc(sizeof(RNNoiseFilter));
	return vector<IFilter*>(1, new(mem) RNNoiseFilter(threshold, graceMs));
}
