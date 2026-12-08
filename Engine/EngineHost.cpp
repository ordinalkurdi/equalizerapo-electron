// eapo-engine.exe: the audio engine of Equalizer APO Studio (Electron).
//
// Protocol (UTF-8, one message per line):
//   request   <id> TAB <command> [TAB <argument>]...
//   response  {"id":<id>,"ok":true,...}   or   {"id":<id>,"ok":false,"error":"..."}
//   events    {"event":"levels","v":{"<stripId>":0.42,...}}   every 50 ms while streams run
//             {"event":"lost","stripId":"..."}                 a device of that stream was removed / changed
//             {"event":"panel","stripId":"..","slot":N,"extra":"ChunkData \"..\""}   plug-in parameters changed in its window
//             {"event":"panelClosed","stripId":"..","slot":N}
//
// Commands
//   devices                                   real render + capture endpoints (driver endpoints excluded)
//   pool                                      the virtual endpoints of the EapoVad driver
//   start <stripId> <virtualId> <physicalId> <configPath> <physicalName> <virtualName> [<latencyMs>]
//   stop <stripId>
//   apostatus <endpointId>                    is the APO installed on this (microphone) device? -> registered, installed, configPath
//   apoinstall <endpointId> <configDir>       install the APO on the device (UAC prompt), config folder = configDir
//   apouninstall <endpointId>                 remove it again (UAC prompt)
//   panel <stripId> <slot> <library> <extra>  open the window of a VST plug-in (extra = options after Library "...")
//   closepanel <stripId> <slot>
//   quit
#include "stdafx.h"
#include <initguid.h>
#include <mmdeviceapi.h>
#include <functiondiscoverykeys_devpkey.h>
#include <propvarutil.h>
#include <wrl/client.h>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>
#include <fcntl.h>
#include <io.h>
#include "VirtualDeviceStream.h"
#include "ApoSupport.h"
#include "PluginPanel.h"

using Microsoft::WRL::ComPtr;
using eapo::VirtualDeviceStream;

namespace
{
std::mutex outMutex;

std::string toUtf8(const std::wstring& w)
{
	if (w.empty())
		return "";
	int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), NULL, 0, NULL, NULL);
	std::string s(n, '\0');
	WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), &s[0], n, NULL, NULL);
	return s;
}

std::wstring fromUtf8(const std::string& s)
{
	if (s.empty())
		return L"";
	int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), NULL, 0);
	std::wstring w(n, L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), &w[0], n);
	return w;
}

std::string jsonString(const std::string& s)
{
	std::string o = "\"";
	for (unsigned char c : s)
	{
		switch (c)
		{
		case '"': o += "\\\""; break;
		case '\\': o += "\\\\"; break;
		case '\n': o += "\\n"; break;
		case '\r': o += "\\r"; break;
		case '\t': o += "\\t"; break;
		default:
			if (c < 0x20)
			{
				char buf[8];
				snprintf(buf, sizeof(buf), "\\u%04x", c);
				o += buf;
			}
			else
				o += (char)c;
		}
	}
	return o + "\"";
}

void emit(const std::string& line)
{
	std::lock_guard<std::mutex> lock(outMutex);
	fwrite(line.data(), 1, line.size(), stdout);
	fputc('\n', stdout);
	fflush(stdout);
}

void reply(int id, bool ok, const std::string& rest)
{
	std::string s = "{\"id\":" + std::to_string(id) + ",\"ok\":" + (ok ? "true" : "false");
	if (!rest.empty())
		s += "," + rest;
	emit(s + "}");
}

void fail(int id, const std::string& error)
{
	reply(id, false, "\"error\":" + jsonString(error));
}

std::wstring property(IPropertyStore* store, const PROPERTYKEY& key)
{
	PROPVARIANT v;
	PropVariantInit(&v);
	std::wstring r;
	if (SUCCEEDED(store->GetValue(key, &v)) && v.vt == VT_LPWSTR && v.pwszVal != NULL)
		r = v.pwszVal;
	PropVariantClear(&v);
	return r;
}

struct Endpoint
{
	std::wstring id, name;
	bool driver = false; // created by the EapoVad driver
	bool capture = false;
};

// Endpoints of the driver are recognised by the adapter name of their interface (not by the endpoint name, which
// the app may change).
std::vector<Endpoint> enumerate(EDataFlow flow)
{
	std::vector<Endpoint> result;
	ComPtr<IMMDeviceEnumerator> enumerator;
	ComPtr<IMMDeviceCollection> collection;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), NULL, CLSCTX_ALL, IID_PPV_ARGS(&enumerator))))
		return result;
	if (FAILED(enumerator->EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, &collection)))
		return result;

	UINT count = 0;
	collection->GetCount(&count);
	for (UINT i = 0; i < count; i++)
	{
		ComPtr<IMMDevice> device;
		ComPtr<IPropertyStore> store;
		LPWSTR id = NULL;
		if (FAILED(collection->Item(i, &device)) || FAILED(device->GetId(&id)))
			continue;
		Endpoint e;
		e.id = id;
		CoTaskMemFree(id);
		e.capture = flow == eCapture;
		if (SUCCEEDED(device->OpenPropertyStore(STGM_READ, &store)))
		{
			e.name = property(store.Get(), PKEY_Device_FriendlyName);
			std::wstring adapter = property(store.Get(), PKEY_DeviceInterface_FriendlyName);
			e.driver = adapter.find(L"Equalizer APO Virtual Audio") != std::wstring::npos || e.name.find(L"Equalizer APO Output") != std::wstring::npos;
		}
		result.push_back(e);
	}
	return result;
}

// Best effort: endpoint property stores are write protected for normal users.
bool tryRename(const std::wstring& endpointId, const std::wstring& newName)
{
	if (newName.empty())
		return false;
	ComPtr<IMMDeviceEnumerator> enumerator;
	ComPtr<IMMDevice> device;
	ComPtr<IPropertyStore> store;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), NULL, CLSCTX_ALL, IID_PPV_ARGS(&enumerator))))
		return false;
	if (FAILED(enumerator->GetDevice(endpointId.c_str(), &device)))
		return false;
	if (FAILED(device->OpenPropertyStore(STGM_WRITE, &store)))
		return false;
	PROPVARIANT v;
	if (FAILED(InitPropVariantFromString(newName.c_str(), &v)))
		return false;
	HRESULT hr = store->SetValue(PKEY_Device_DeviceDesc, v);
	if (SUCCEEDED(hr))
		hr = store->Commit();
	PropVariantClear(&v);
	return SUCCEEDED(hr);
}

struct Running
{
	std::unique_ptr<VirtualDeviceStream> stream;
	bool lostReported = false;
};

std::mutex streamsMutex;
std::map<std::string, Running> streams;
std::atomic<bool> quitting{false};
std::unique_ptr<eapo::PluginPanels> panels;

void levelLoop()
{
	while (!quitting)
	{
		std::this_thread::sleep_for(std::chrono::milliseconds(50));
		std::string levels;
		std::vector<std::string> lost;
		{
			std::lock_guard<std::mutex> lock(streamsMutex);
			for (auto& kv : streams)
			{
				char buf[32];
				snprintf(buf, sizeof(buf), "%.3f", kv.second.stream->takePeak());
				levels += (levels.empty() ? "" : ",") + jsonString(kv.first) + ":" + buf;
				if (kv.second.stream->deviceLost() && !kv.second.lostReported)
				{
					kv.second.lostReported = true;
					lost.push_back(kv.first);
				}
			}
		}
		if (!levels.empty())
			emit("{\"event\":\"levels\",\"v\":{" + levels + "}}");
		for (const std::string& id : lost)
			emit("{\"event\":\"lost\",\"stripId\":" + jsonString(id) + "}");
	}
}

std::vector<std::string> split(const std::string& line)
{
	std::vector<std::string> parts;
	std::string cur;
	for (char c : line)
	{
		if (c == '\t')
		{
			parts.push_back(cur);
			cur.clear();
		}
		else if (c != '\r')
			cur += c;
	}
	parts.push_back(cur);
	return parts;
}

void handle(const std::vector<std::string>& p)
{
	if (p.size() < 2)
		return;
	int id = atoi(p[0].c_str());
	const std::string& cmd = p[1];

	if (cmd == "devices")
	{
		std::string list;
		for (EDataFlow flow : {eRender, eCapture})
			for (const Endpoint& e : enumerate(flow))
				if (!e.driver)
					list += (list.empty() ? "" : ",") + std::string("{\"id\":") + jsonString(toUtf8(e.id)) + ",\"name\":" + jsonString(toUtf8(e.name)) +
						",\"kind\":" + (e.capture ? "\"input\"" : "\"output\"") + "}";
		reply(id, true, "\"devices\":[" + list + "]");
	}
	else if (cmd == "pool")
	{
		std::string list;
		for (const Endpoint& e : enumerate(eRender))
			if (e.driver)
				list += (list.empty() ? "" : ",") + std::string("{\"id\":") + jsonString(toUtf8(e.id)) + ",\"name\":" + jsonString(toUtf8(e.name)) + "}";
		reply(id, true, "\"pool\":[" + list + "]");
	}
	else if (cmd == "start" && p.size() >= 7)
	{
		const std::string& stripId = p[2];
		{
			std::lock_guard<std::mutex> lock(streamsMutex);
			streams.erase(stripId); // restart cleanly
		}
		eapo::StreamOptions o;
		o.virtualDeviceId = fromUtf8(p[3]);
		o.physicalDeviceId = fromUtf8(p[4]);
		o.configPath = fromUtf8(p[5]);
		o.deviceName = fromUtf8(p[6]);
		if (p.size() >= 9)
			o.targetLatencyMs = (unsigned)(std::min)(500, (std::max)(10, atoi(p[8].c_str())));

		Running r;
		r.stream.reset(new VirtualDeviceStream());
		std::wstring error;
		if (!r.stream->start(o, error))
		{
			fail(id, toUtf8(error));
			return;
		}
		bool renamed = p.size() >= 8 && tryRename(o.virtualDeviceId, fromUtf8(p[7]));
		{
			std::lock_guard<std::mutex> lock(streamsMutex);
			streams[stripId] = std::move(r);
		}
		reply(id, true, std::string("\"renamed\":") + (renamed ? "true" : "false"));
	}
	else if (cmd == "stop" && p.size() >= 3)
	{
		std::unique_ptr<VirtualDeviceStream> old;
		{
			std::lock_guard<std::mutex> lock(streamsMutex);
			auto it = streams.find(p[2]);
			if (it != streams.end())
			{
				old = std::move(it->second.stream);
				streams.erase(it);
			}
		}
		old.reset(); // stops the threads outside of the lock
		reply(id, true, "");
	}
	else if (cmd == "apostatus" && p.size() >= 3)
	{
		eapo::ApoStatus st = eapo::apoStatus(fromUtf8(p[2]));
		reply(id, true, std::string("\"registered\":") + (st.registered ? "true" : "false") + ",\"audioDgOk\":" + (st.audioDgOk ? "true" : "false") +
			",\"installed\":" + (st.installed ? "true" : "false") + ",\"configPath\":" + jsonString(toUtf8(st.configPath)));
	}
	else if ((cmd == "apoinstall" && p.size() >= 4) || (cmd == "apouninstall" && p.size() >= 3))
	{
		std::wstring args = L"--apo " + std::wstring(cmd == "apoinstall" ? L"install" : L"uninstall") + L" \"" + fromUtf8(p[2]) + L"\"";
		if (cmd == "apoinstall")
			args += L" \"" + fromUtf8(p[3]) + L"\"";
		int code = eapo::apoRunElevated(args);
		switch (code)
		{
		case 0: reply(id, true, ""); break;
		case -1: fail(id, "Administrator permission is needed to install the microphone effect and was not granted."); break;
		case 2: fail(id, "EqualizerAPO.dll could not be registered (is it next to eapo-engine.exe?)."); break;
		case 4: fail(id, "The device was not found."); break;
		default: fail(id, "Installing the microphone effect failed (code " + std::to_string(code) + ")."); break;
		}
	}
	else if (cmd == "panel" && p.size() >= 5)
	{
		std::wstring error;
		if (panels->open(p[2], atoi(p[3].c_str()), fromUtf8(p[4]), p.size() >= 6 ? fromUtf8(p[5]) : L"", error))
			reply(id, true, "");
		else
			fail(id, toUtf8(error));
	}
	else if (cmd == "closepanel" && p.size() >= 4)
	{
		panels->close(p[2], atoi(p[3].c_str()));
		reply(id, true, "");
	}
	else if (cmd == "quit")
	{
		quitting = true;
		reply(id, true, "");
	}
	else
		fail(id, "unknown command: " + cmd);
}
}

int wmain(int argc, wchar_t** argv)
{
	if (argc >= 2 && std::wstring(argv[1]) == L"--apo")
		return eapo::apoHelperMain(argc, argv); // elevated one-shot: install / uninstall the APO on a device

	CoInitializeEx(NULL, COINIT_MULTITHREADED);
	_setmode(_fileno(stdout), _O_BINARY); // no CRLF translation: the protocol is LF terminated

	panels.reset(new eapo::PluginPanels(
		[](const std::string& stripId, int slot, const std::wstring& extra) {
			emit("{\"event\":\"panel\",\"stripId\":" + jsonString(stripId) + ",\"slot\":" + std::to_string(slot) + ",\"extra\":" + jsonString(toUtf8(extra)) + "}");
		},
		[](const std::string& stripId, int slot) {
			emit("{\"event\":\"panelClosed\",\"stripId\":" + jsonString(stripId) + ",\"slot\":" + std::to_string(slot) + "}");
		}));

	std::thread levels(levelLoop);
	std::string line;
	while (!quitting && std::getline(std::cin, line))
		handle(split(line));

	quitting = true;
	panels->closeAll();
	levels.join();
	{
		std::lock_guard<std::mutex> lock(streamsMutex);
		streams.clear(); // stops all streams
	}
	CoUninitialize();
	return 0;
}
