// Minimal ASIO host definitions: just enough to open an ASIO driver and play on its outputs.
//
// ASIO drivers are in-process COM objects registered under HKLM\SOFTWARE\ASIO\<driver name>; the CLSID value is
// both the class id and the interface id of the driver (that is how the ASIO COM convention works). The layout
// of IASIO below is the public driver interface, written out here so the Steinberg SDK is not needed to build.
#pragma once

#include <string>
#include <vector>
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

namespace eapo
{
namespace asio
{
typedef long ASIOBool;
typedef long ASIOError;
typedef double ASIOSampleRate;
typedef long ASIOSampleType;

const ASIOBool ASIOFalse = 0;
const ASIOBool ASIOTrue = 1;
const ASIOError ASE_OK = 0;
const ASIOError ASE_SUCCESS = 0x3f4847a0; // returned by future() calls that succeeded

enum SampleType : long
{
	ASIOSTInt16MSB = 0,
	ASIOSTInt24MSB = 1,
	ASIOSTInt32MSB = 2,
	ASIOSTFloat32MSB = 3,
	ASIOSTFloat64MSB = 4,
	ASIOSTInt16LSB = 16,
	ASIOSTInt24LSB = 17,
	ASIOSTInt32LSB = 18,
	ASIOSTFloat32LSB = 19,
	ASIOSTFloat64LSB = 20,
	ASIOSTInt32LSB16 = 24,
	ASIOSTInt32LSB18 = 25,
	ASIOSTInt32LSB20 = 26,
	ASIOSTInt32LSB24 = 27
};

enum Message : long
{
	kAsioSelectorSupported = 1,
	kAsioEngineVersion = 2,
	kAsioResetRequest = 3,
	kAsioBufferSizeChange = 4,
	kAsioResyncRequest = 5,
	kAsioLatenciesChanged = 6,
	kAsioSupportsTimeInfo = 7,
	kAsioSupportsTimeCode = 8
};

struct ASIOChannelInfo
{
	long channel;
	ASIOBool isInput;
	ASIOBool isActive;
	long channelGroup;
	ASIOSampleType type;
	char name[32];
};

struct ASIOBufferInfo
{
	ASIOBool isInput;
	long channelNum;
	void* buffers[2]; // double buffer, filled in by createBuffers()
};

struct ASIOCallbacks
{
	void(__cdecl* bufferSwitch)(long doubleBufferIndex, ASIOBool directProcess);
	void(__cdecl* sampleRateDidChange)(ASIOSampleRate sRate);
	long(__cdecl* asioMessage)(long selector, long value, void* message, double* opt);
	void*(__cdecl* bufferSwitchTimeInfo)(void* params, long doubleBufferIndex, ASIOBool directProcess); // ASIOTime*
};

// The order of the methods is the vtable order of the driver: never reorder.
struct IASIO : public IUnknown
{
	virtual ASIOBool init(void* sysHandle) = 0;
	virtual void getDriverName(char* name) = 0;
	virtual long getDriverVersion() = 0;
	virtual void getErrorMessage(char* string) = 0;
	virtual ASIOError start() = 0;
	virtual ASIOError stop() = 0;
	virtual ASIOError getChannels(long* numInputChannels, long* numOutputChannels) = 0;
	virtual ASIOError getLatencies(long* inputLatency, long* outputLatency) = 0;
	virtual ASIOError getBufferSize(long* minSize, long* maxSize, long* preferredSize, long* granularity) = 0;
	virtual ASIOError canSampleRate(ASIOSampleRate sampleRate) = 0;
	virtual ASIOError getSampleRate(ASIOSampleRate* sampleRate) = 0;
	virtual ASIOError setSampleRate(ASIOSampleRate sampleRate) = 0;
	virtual ASIOError getClockSources(void* clocks, long* numSources) = 0;
	virtual ASIOError setClockSource(long reference) = 0;
	virtual ASIOError getSamplePosition(void* sPos, void* tStamp) = 0;
	virtual ASIOError getChannelInfo(ASIOChannelInfo* info) = 0;
	virtual ASIOError createBuffers(ASIOBufferInfo* bufferInfos, long numChannels, long bufferSize, ASIOCallbacks* callbacks) = 0;
	virtual ASIOError disposeBuffers() = 0;
	virtual ASIOError controlPanel() = 0;
	virtual ASIOError future(long selector, void* opt) = 0;
	virtual ASIOError outputReady() = 0;
};

// Converts `frames` samples of one channel (float, -1..1) into the driver's sample format.
// Returns false for a sample type this host does not know (big-endian formats).
bool isSupportedSampleType(ASIOSampleType type);
void convertToAsio(const float* src, size_t srcStride, void* dst, ASIOSampleType type, unsigned frames);
}

struct AsioDriverInfo
{
	std::wstring name; // the registry key name: shown in the UI and used to select the driver
	CLSID clsid{};
};

// Drivers registered on this machine (for the bitness of this process). Needs no COM.
std::vector<AsioDriverInfo> listAsioDrivers();
}
