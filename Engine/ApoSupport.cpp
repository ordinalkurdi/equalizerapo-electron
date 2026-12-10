#include "stdafx.h"
#include <shellapi.h>
#include <objbase.h>
#include <sddl.h>
#include <shlwapi.h>
#include <atomic>
#include <thread>
#include "DeviceAPOInfo.h"
#include "helpers/RegistryHelper.h"
#include "ApoSupport.h"

#pragma comment(lib, "advapi32.lib")
#pragma comment(lib, "shlwapi.lib")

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

	const wchar_t* verifiedValue = L"StudioVerified";

	std::wstring childKey(const std::wstring& guid)
	{
		return APP_REGPATH L"\\Child APOs\\" + guid;
	}

	// Effect values of an endpoint: LFX, GFX, SFX, MFX, EFX and the composite SFX/MFX/EFX lists
	const int effectIds[] = {1, 2, 5, 6, 7, 13, 14, 15};

	// copies one value with its type; returns false if the source does not have it
	bool copyValue(const std::wstring& from, const std::wstring& to, const std::wstring& name)
	{
		HKEY source, target;
		if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, from.c_str(), 0, KEY_QUERY_VALUE | KEY_WOW64_64KEY, &source) != ERROR_SUCCESS)
			return false;
		BYTE data[4096];
		DWORD type = 0, size = sizeof(data);
		LSTATUS status = RegQueryValueExW(source, name.c_str(), NULL, &type, data, &size);
		RegCloseKey(source);
		if (status != ERROR_SUCCESS)
			return false;
		if (RegOpenKeyExW(HKEY_LOCAL_MACHINE, to.c_str(), 0, KEY_SET_VALUE | KEY_WOW64_64KEY, &target) != ERROR_SUCCESS)
			throw DeviceException(L"cannot write " + to);
		status = RegSetValueExW(target, name.c_str(), 0, type, data, size);
		RegCloseKey(target);
		if (status != ERROR_SUCCESS)
			throw DeviceException(L"cannot write " + name);
		return true;
	}

	std::wstring fxPath(const std::wstring& guid, bool input)
	{
		return std::wstring(L"SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\MMDevices\\Audio\\") +
			(input ? L"Capture\\" : L"Render\\") + guid + L"\\FxProperties";
	}

	std::wstring backupPath(const std::wstring& guid)
	{
		return L"SOFTWARE\\EqualizerAPO\\StudioBackup\\" + guid;
	}

	std::wstring effectName(int id)
	{
		return L"{d04e05a6-594b-4fb6-a80d-01af5eed7d1d}," + std::to_wstring(id);
	}

	// removes every effect from the device, remembering each one for restoreEffects()
	void clearEffects(const std::wstring& guid, bool input)
	{
		RegistryHelper::createKey(APP_REGPATH L"\\StudioBackup");
		RegistryHelper::createKey(APP_REGPATH L"\\StudioBackup\\" + guid);
		for (int id : effectIds)
		{
			if (copyValue(fxPath(guid, input), backupPath(guid), effectName(id)))
				RegistryHelper::deleteValue(L"HKEY_LOCAL_MACHINE\\" + fxPath(guid, input), effectName(id));
		}
	}

	void restoreEffects(const std::wstring& guid, bool input)
	{
		const std::wstring key = APP_REGPATH L"\\StudioBackup\\" + guid;
		if (!RegistryHelper::keyExists(key))
			return;
		for (int id : effectIds)
			copyValue(backupPath(guid), fxPath(guid, input), effectName(id));
		RegistryHelper::deleteKey(key);
	}

	// Listens on the pipe the APO reports to (DeviceTestPipeName) while a test stream is opened on the device.
	// Returns true if Windows really loaded the wanted APO stage there. Throws DeviceException if no stream opens.
	bool apoLoads(DeviceAPOInfo& info, const std::wstring& guid)
	{
		const std::wstring name = L"EqualizerAPOStudioTest" + std::to_wstring(GetCurrentProcessId());
		const std::wstring path = L"\\\\.\\pipe\\" + name;
		// the APO lives in audiodg (LOCAL SERVICE), which needs write access
		SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, FALSE};
		if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(L"D:(A;;GA;;;BA)(A;;GA;;;SY)(A;;GA;;;LS)(A;;GW;;;WD)",
				SDDL_REVISION_1, &sa.lpSecurityDescriptor, NULL))
			throw DeviceException(L"pipe security");
		HANDLE pipe = CreateNamedPipeW(path.c_str(), PIPE_ACCESS_INBOUND, PIPE_TYPE_MESSAGE | PIPE_READMODE_MESSAGE | PIPE_WAIT,
			1, 0, 4096, 0, &sa);
		LocalFree(sa.lpSecurityDescriptor);
		if (pipe == INVALID_HANDLE_VALUE)
			throw DeviceException(L"pipe");

		const std::string wantedGuid(guid.begin(), guid.end());
		const std::string wantedStage = info.isInput() ? "\"PreMix\"" : "\"PostMix\""; // outputs process in post-mix
		std::atomic<bool> stop(false), loaded(false), done(false);
		std::thread reader([&]() {
			while (!stop)
			{
				if (ConnectNamedPipe(pipe, NULL) || GetLastError() == ERROR_PIPE_CONNECTED)
				{
					char buffer[1024] = {};
					DWORD n = 0;
					if (ReadFile(pipe, buffer, sizeof(buffer) - 1, &n, NULL) && n > 0 &&
						StrStrIA(buffer, wantedGuid.c_str()) != NULL && strstr(buffer, wantedStage.c_str()) != NULL)
						loaded = true;
				}
				DisconnectNamedPipe(pipe);
			}
			done = true;
		});

		bool opened = false;
		try
		{
			RegistryHelper::writeValue(APP_REGPATH, L"DeviceTestPipeName", name);
			// right after a service restart the device may need a moment
			for (int attempt = 0; attempt < 10 && !opened; attempt++)
			{
				try
				{
					info.testAPOInstallation();
					opened = true;
				}
				catch (DeviceException&)
				{
					Sleep(1000);
				}
			}
			Sleep(1000);
			RegistryHelper::deleteValue(APP_REGPATH, L"DeviceTestPipeName");
		}
		catch (...)
		{
		}

		stop = true;
		// wake the reader out of ConnectNamedPipe/ReadFile; repeat, it may not be blocked yet at the first try
		while (!done)
		{
			HANDLE wake = CreateFileW(path.c_str(), GENERIC_WRITE, 0, NULL, OPEN_EXISTING, 0, NULL);
			if (wake != INVALID_HANDLE_VALUE)
				CloseHandle(wake);
			else
				CancelSynchronousIo((HANDLE)reader.native_handle());
			Sleep(50);
		}
		reader.join();
		CloseHandle(pipe);

		// a failed APO can also make the stream fail to open, so a load report counts either way
		if (!opened && !loaded)
			throw DeviceException(L"could not open a test stream");
		return loaded;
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
		const std::wstring guid = guidFromEndpointId(endpointId);
		st.installed = info.load(guid) && info.isInstalled() && !info.isEnhancementsDisabled();
		// installed but never seen loading: let the elevated helper test it once
		st.needsRepair = st.installed && !info.isDisabled() && !info.isUnplugged() &&
			!(RegistryHelper::keyExists(childKey(guid)) && RegistryHelper::valueExists(childKey(guid), verifiedValue));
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
				restoreEffects(guid, info.isInput());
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

		// Registry entries alone prove nothing: some drivers never load a given slot. Open a stream and
		// wait for the APO to report; if it does not, try the other slots (like Device Selector's options).
		DeviceAPOInfo check;
		if (!check.load(guid) || !check.isInstalled())
			return 5;
		if (check.isDisabled() || check.isUnplugged())
			return 0; // cannot be tested now; apoStatus() does not ask for repair in this state

		const DeviceAPOInfo::InstallState original = check.getCurrentInstallState();
		bool works;
		try
		{
			works = apoLoads(check, guid);
		}
		catch (DeviceException&)
		{
			return 6;
		}

		auto switchTo = [&](const DeviceAPOInfo::InstallState& state) {
			DeviceAPOInfo next;
			if (!next.load(guid))
				throw DeviceException(L"device lost");
			next.getSelectedInstallState() = state;
			if (next.isInstalled())
				next.reinstall();
			else
				next.install();
			restartAudioService();
		};

		for (auto mode : {DeviceAPOInfo::INSTALL_LFX_GFX, DeviceAPOInfo::INSTALL_SFX_MFX, DeviceAPOInfo::INSTALL_SFX_EFX})
		{
			if (works)
				break;
			// for microphones SFX/MFX and SFX/EFX write the same single value
			if (mode == original.installMode || (check.isInput() && mode != DeviceAPOInfo::INSTALL_LFX_GFX &&
				original.installMode != DeviceAPOInfo::INSTALL_LFX_GFX))
				continue;
			if (check.isInput() && mode == DeviceAPOInfo::INSTALL_SFX_MFX && original.installMode == DeviceAPOInfo::INSTALL_LFX_GFX)
				continue;
			DeviceAPOInfo::InstallState state = original;
			state.installMode = mode;
			switchTo(state);
			DeviceAPOInfo tested;
			if (tested.load(guid))
			{
				try
				{
					works = apoLoads(tested, guid);
				}
				catch (DeviceException&)
				{
				}
			}
		}

		// Last resort: another effect on the device (driver or other software) is in the way.
		// Remove them all from this device only and try again; they are put back if that does not help.
		if (!works)
		{
			auto removeApo = [&]() {
				DeviceAPOInfo current;
				if (current.load(guid) && current.isInstalled())
					current.uninstall();
			};
			removeApo();
			clearEffects(guid, check.isInput());

			DeviceAPOInfo::InstallState state = original;
			state.useOriginalAPOPreMix = false; // do not chain the removed effects behind ours
			state.useOriginalAPOPostMix = false;
			for (auto mode : {DeviceAPOInfo::INSTALL_SFX_EFX, DeviceAPOInfo::INSTALL_SFX_MFX, DeviceAPOInfo::INSTALL_LFX_GFX})
			{
				if (check.isInput() && mode == DeviceAPOInfo::INSTALL_SFX_MFX)
					continue;
				state.installMode = mode;
				switchTo(state);
				DeviceAPOInfo tested;
				if (tested.load(guid))
				{
					try
					{
						works = apoLoads(tested, guid);
					}
					catch (DeviceException&)
					{
					}
				}
				if (works)
					break;
			}

			if (!works)
			{
				removeApo();
				restoreEffects(guid, check.isInput());
				restartAudioService(); // leave the device as Windows had it
				return 5;
			}
		}
		RegistryHelper::writeValue(childKey(guid), verifiedValue, L"1");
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
