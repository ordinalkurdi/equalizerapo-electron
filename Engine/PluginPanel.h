// Opens the own window of a VST2 / VST3 plug-in ("panel") inside the engine process.
// The window runs on its own thread (STA + message loop). Parameter changes are reported as a new options string
// for the VSTPlugin config line (ChunkData "..." or name/value pairs), so they end up in the strip's config.
//
// - the window is owned by the Studio window (stays in front of it) and opens next to the mouse cursor
// - live audio of the strip's device is fed into the panel's plug-in instance, so its meters / visualizers react
#pragma once
#include <functional>
#include <memory>
#include <string>
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

namespace eapo
{
struct PanelContext
{
	HWND owner = NULL; // the Studio main window (may be NULL)
	std::wstring sourceId; // device whose signal is fed into the plug-in ("" = none)
	bool sourceIsCapture = false; // microphone (true) or loopback of a playback device (false)
	std::wstring listenId; // the strip's Listen output: only for the user's ears, never fed into the panel
};

class PluginPanels
{
public:
	// slotKey identifies the slot independent of its position (slots can be swapped while a panel is open)
	using StateFn = std::function<void(const std::string& stripId, const std::string& slotKey, const std::wstring& extra)>;
	using ClosedFn = std::function<void(const std::string& stripId, const std::string& slotKey)>;

	PluginPanels(StateFn onState, ClosedFn onClosed);
	~PluginPanels();

	// extra = everything after Library "..." of the config line. Returns false and fills error if the plug-in can not be opened.
	bool open(const std::string& stripId, const std::string& slotKey, const std::wstring& library, const std::wstring& extra,
		const PanelContext& context, std::wstring& error);
	void close(const std::string& stripId, const std::string& slotKey);
	void closeAll();

private:
	struct Impl;
	std::unique_ptr<Impl> impl;
};
}
