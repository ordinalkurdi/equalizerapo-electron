# Architecture

Equalizer APO Studio is **one Electron application**. Everything the old Equalizer APO tools did (device selection,
editors, plug-in panels, presets) is built into it. This repo only keeps the C++ pieces the Studio needs.

## Repository layout
| Folder | What it is |
|--------|-----------|
| `studio/` | the Electron app (React UI, main process, tests) - **this is the product** |
| `Engine/` | `eapo-engine.exe`: the native audio engine the app talks to (WASAPI streams, plug-in panels, microphone APO install) |
| root `*.cpp/*.h`, `filters/`, `helpers/`, `parser/`, `Common.vcxproj` | the filter core from Equalizer APO (biquads, graphic EQ, convolution, VST host, config parser) = `Common.lib` |
| `EqualizerAPO/` | `EqualizerAPO.dll`, the APO that Windows loads for **microphones** |
| `Driver/EapoVad/` | virtual audio driver (fork of SysVAD) that provides the virtual output devices |
| `deps/` | FFTW, libsndfile, muParserX (built by CI) |
| `libHybridConv-0.1.1/` | convolution library used by the filter core |

## Outputs: virtual devices
    apps -> "<Device> (Changed)"  (an endpoint of the EapoVad driver, a sink)
         -> WASAPI loopback capture               [Engine/VirtualDeviceStream]
         -> FilterEngine with that strip's config.txt
         -> WASAPI render on the real device

The real device is only opened as a normal render client; nothing is installed to it. The driver provides a fixed pool
of 8 endpoints (PortCls can not create endpoints at runtime); the app assigns a free one to every strip.

## Microphones: the original Equalizer APO method
The APO is installed on the real capture device (`Engine/ApoSupport.cpp`, elevated helper, UAC prompt). Windows' audio
service loads `EqualizerAPO.dll` and reads `<data dir>/apo/config.txt`, which the app generates: one
`Device: {guid}` + `Include: <strip config>` block per microphone strip.

## One config file per strip
Each strip writes `config.txt` (Preamp = fader, channel matrix = pan/swap/phase/mono, delay, 3 band EQ, then one line
per slot). `FilterEngine` runs in *standalone mode* (`setStandalone`): it loads that file without the registry and reloads
it whenever it changes, so every edit is heard immediately.

## UI <-> engine
`studio/src/main/engine/NativeEngine.ts` speaks a line protocol with `eapo-engine.exe` over stdin/stdout (described at
the top of `Engine/EngineHost.cpp`). The engine is a separate process, so a crashing plug-in can not take the UI down.
Plug-in panels (`Engine/PluginPanel.cpp`) are native windows in that process; parameter changes are sent back as
`ChunkData "..."` and stored in the slot.

## Open items
* Virtual **input devices** ("<mic> (Changed)") need cable pairs in the driver (render+capture endpoints sharing a
  ring buffer). Microphones work through the APO method meanwhile.
* The driver is unsigned (test-signing only); distributing it needs an EV certificate + Microsoft attestation signing.
* Windows endpoint renaming to `<device> (Changed)` is best effort (needs administrator rights).
* ARM64 builds were dropped with the old CI; re-add a matrix entry in `.github/workflows/build.yml` when needed.
