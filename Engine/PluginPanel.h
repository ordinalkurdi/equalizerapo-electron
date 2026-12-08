// Opens the own window of a VST2 / VST3 plug-in ("panel") inside the engine process.
// The window runs on its own thread (STA + message loop). Parameter changes are reported as a new options string
// for the VSTPlugin config line (ChunkData "..." or name/value pairs), so they end up in the strip's config.txt.
#pragma once
#include <functional>
#include <memory>
#include <string>

namespace eapo
{
class PluginPanels
{
public:
	using StateFn = std::function<void(const std::string& stripId, int slot, const std::wstring& extra)>;
	using ClosedFn = std::function<void(const std::string& stripId, int slot)>;

	PluginPanels(StateFn onState, ClosedFn onClosed);
	~PluginPanels();

	// extra = everything after Library "..." of the config line. Returns false and fills error if the plug-in can not be opened.
	bool open(const std::string& stripId, int slot, const std::wstring& library, const std::wstring& extra, std::wstring& error);
	void close(const std::string& stripId, int slot);
	void closeAll();

private:
	struct Impl;
	std::unique_ptr<Impl> impl;
};
}
