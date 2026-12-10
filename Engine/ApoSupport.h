// Microphone support "like the original Equalizer APO": the APO (EqualizerAPO.dll) is installed on the capture device
// and processes the signal inside Windows' audio service, driven by config files.
// Installing needs administrator rights, so it runs as an elevated one-shot of this very exe:
//     eapo-engine.exe --apo install <endpointId> <configDir>
//     eapo-engine.exe --apo uninstall <endpointId>
// Exit codes: 0 ok, 2 APO could not be registered, 3 install failed, 4 device not found,
// 5 Windows does not load the APO on the device, 6 the device could not be opened for the test
#pragma once
#include <string>

namespace eapo
{
struct ApoStatus
{
	bool registered = false; // EqualizerAPO.dll is registered as COM / APO
	bool audioDgOk = false; // protected audiodg is disabled (otherwise Windows refuses unsigned APOs)
	bool installed = false; // installed on this device
	bool needsRepair = false;
	std::wstring configPath; // folder the APO reads config.txt from (HKLM\SOFTWARE\EqualizerAPO\ConfigPath)
};

// the {guid} part of an endpoint id like "{0.0.1.00000000}.{xxxxxxxx-...}"
std::wstring guidFromEndpointId(const std::wstring& endpointId);

ApoStatus apoStatus(const std::wstring& endpointId);

// Starts the elevated helper (UAC prompt) and waits. Returns its exit code, or -1 if the prompt was refused / failed.
int apoRunElevated(const std::wstring& arguments);

// Entry of the elevated helper (argv[1] == L"--apo")
int apoHelperMain(int argc, wchar_t** argv);
}
