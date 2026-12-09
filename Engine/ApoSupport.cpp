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

// DeviceAPOInfo addresses the device by its MMDevices registry key, which is the whole endpoint id
// ("{0.0.0.00000000}.{guid}") - the bare {guid} only exists as a property value inside it. Handing it a bare GUID
// made it fall back to the Capture tree, so an install went to a key Windows never loads: the effects then
// never applied on that device (typical for a newly connected one), while the app verified its own bogus keys.
// Accept the bare GUID from older callers and resolve it to the endpoint id it belongs to.
std::wstring resolveEndpointId(std::wstring id)
{
	while (!id.empty() && (id[0] == L'"' || id[0] == L' '))
		id.erase(0, 1);
	while (!id.empty() && (id.back() == L'"' || id.back() == L' ' || id.back() == L'\r' || id.back() == L'\n'))
		id.pop_back();
	if (id.empty())
		return id;

	// already a full endpoint id ("{0.0....}.{guid}")?
	if (id.find(L'.') != std::wstring::npos && id.find(L"{0.0.") == 0)
		return id;

	const std::wstring bare = guidFromEndpointId(id);
	for (const wchar_t* tree : {L"HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Render",
		 L"HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\Capture"})
	{
		try
		{
			for (const std::wstring& key : RegistryHelper::enumSubKeys(tree))
			{
				if (key.size() >= bare.size() &&
					_wcsicmp(key.c_str() + (key.size() - bare.size()), bare.c_str()) == 0)
					return key; // the subkey name without its parent path
			}
		}
		catch (...)
		{
		}
	}
	return id;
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
		// the whole endpoint id, see resolveEndpointId()
		st.installed = info.load(resolveEndpointId(endpointId)) && info.isInstalled() && !info.isEnhancementsDisabled();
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
	const std::wstring guid = resolveEndpointId(argv[3]); // whole endpoint id, see resolveEndpointId()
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
