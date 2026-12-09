#include "stdafx.h"
#include <shellapi.h>
#include <objbase.h>
#include "DeviceAPOInfo.h"
#include "helpers/RegistryHelper.h"
#include "ApoSupport.h"

namespace eapo
{
namespace
{
	std::wstring exePath()
	{
		wchar_t path[MAX_PATH * 2];
		DWORD n = GetModuleFileNameW(NULL, path, (DWORD)(sizeof(path) / sizeof(path[0])));
		return std::wstring(path, n);
	}

	std::wstring exeDir()
	{
		std::wstring p = exePath();
		size_t pos = p.find_last_of(L"\\/");
		return pos == std::wstring::npos ? L"." : p.substr(0, pos);
	}

	// runs a hidden process and waits; returns its exit code (or -1)
	int runHidden(const std::wstring& file, const std::wstring& args, DWORD timeoutMs = 60000)
	{
		SHELLEXECUTEINFOW sei = {};
		sei.cbSize = sizeof(sei);
		sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
		sei.lpFile = file.c_str();
		sei.lpParameters = args.c_str();
		sei.nShow = SW_HIDE;
		if (!ShellExecuteExW(&sei) || sei.hProcess == NULL)
			return -1;
		DWORD code = (DWORD)-1;
		if (WaitForSingleObject(sei.hProcess, timeoutMs) == WAIT_OBJECT_0)
			GetExitCodeProcess(sei.hProcess, &code);
		CloseHandle(sei.hProcess);
		return (int)code;
	}

	void restartAudioService()
	{
		runHidden(L"net.exe", L"stop audiosrv /y", 30000);
		runHidden(L"net.exe", L"start audiosrv", 30000);
		runHidden(L"net.exe", L"start audioendpointbuilder", 30000);
	}

	std::wstring quote(const std::wstring& s)
	{
		return L"\"" + s + L"\"";
	}
}

std::wstring guidFromEndpointId(const std::wstring& endpointId)
{
	size_t open = endpointId.rfind(L'{');
	size_t close = endpointId.find(L'}', open == std::wstring::npos ? 0 : open);
	if (open == std::wstring::npos || close == std::wstring::npos)
		return endpointId;
	return endpointId.substr(open, close - open + 1);
}

ApoStatus apoStatus(const std::wstring& endpointId)
{
	ApoStatus st;
	
	try
	{
		st.registered = DeviceAPOInfo::checkAPORegistration(false);
		st.audioDgOk = DeviceAPOInfo::checkProtectedAudioDG(false);
	}
	catch (...)
	{
	}
	try
	{
		DeviceAPOInfo info;
		// MMDevices registry keys are named by the bare {guid}, not by the whole endpoint id
		st.installed = info.load(guidFromEndpointId(endpointId)) && info.isInstalled() && !info.isEnhancementsDisabled();
	}
	catch (...)
	{
	}
	try
	{
		st.configPath = RegistryHelper::readValue(APP_REGPATH, L"ConfigPath");
	}
	catch (...)
	{
	}
	return st;
}

int apoRunElevated(const std::wstring& arguments)
{
	SHELLEXECUTEINFOW sei = {};
	sei.cbSize = sizeof(sei);
	sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC;
	sei.lpVerb = L"runas"; // UAC prompt
	std::wstring file = exePath();
	sei.lpFile = file.c_str();
	sei.lpParameters = arguments.c_str();
	sei.nShow = SW_HIDE;
	if (!ShellExecuteExW(&sei) || sei.hProcess == NULL)
		return -1; // refused (ERROR_CANCELLED) or failed
	DWORD code = (DWORD)-1;
	if (WaitForSingleObject(sei.hProcess, 180000) == WAIT_OBJECT_0)
		GetExitCodeProcess(sei.hProcess, &code);
	CloseHandle(sei.hProcess);
	return (int)code;
}

int apoHelperMain(int argc, wchar_t** argv)
{
	// argv: exe --apo <install|uninstall> <endpointId> [configDir]
	if (argc < 4)
		return 4;
	const std::wstring action = argv[2];
	const std::wstring guid = guidFromEndpointId(argv[3]); // registry key name, see apoStatus()
	CoInitializeEx(NULL, COINIT_MULTITHREADED);

	try
	{
		DeviceAPOInfo info;
		if (!info.load(guid))
			return 4;
		info.getSelectedInstallState() = info.getCurrentInstallState(); // defaults: pre-mix APO for capture devices

		if (action == L"uninstall")
		{
			if (info.isInstalled())
			{
				info.uninstall();
				restartAudioService();
			}
			return 0;
		}

		// ---- install ----
		DeviceAPOInfo::checkProtectedAudioDG(true);
		if (!DeviceAPOInfo::checkAPORegistration(false))
		{
			runHidden(L"regsvr32.exe", L"/s " + quote(exeDir() + L"\\EqualizerAPO.dll"));
			if (!DeviceAPOInfo::checkAPORegistration(false))
				return 2;
		}

		if (argc >= 5)
		{
			const std::wstring configDir = argv[4];
			CreateDirectoryW(configDir.c_str(), NULL);
			RegistryHelper::createKey(APP_REGPATH);
			RegistryHelper::writeValue(APP_REGPATH, L"ConfigPath", configDir);
			// the audio service runs as LOCAL SERVICE and must be able to read the configs
			runHidden(L"icacls.exe", quote(configDir) + L" /grant *S-1-5-19:(OI)(CI)RX *S-1-1-0:(OI)(CI)RX /T /C /Q");
		}

		bool changed = false;
		if (!info.isInstalled())
		{
			info.install();
			changed = true;
		}
		else if (info.canBeUpgraded() || info.hasChanges() || info.isEnhancementsDisabled())
		{
			info.reinstall();
			changed = true;
		}
		if (changed)
			restartAudioService();

		// verify: the registry must really show the APO on this device now (install() silently does nothing
		// when no stage is selected), otherwise the app would report success while nothing is processed
		DeviceAPOInfo check;
		if (!check.load(guid) || !check.isInstalled())
			return 5;
		return 0;
	}
	catch (RegistryException&)
	{
		return 3;
	}
	catch (DeviceException&)
	{
		return 3;
	}
	catch (...)
	{
		return 3;
	}
}
}
