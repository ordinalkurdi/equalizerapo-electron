# Architecture

Equalizer APO Studio is **one Electron application**. Everything the old Equalizer APO tools did (device selection,
editors, plug-in panels, presets) is built into it. This repo only keeps the C++ pieces the Studio needs.

## Repository layout
| Folder | What it is |
|--------|-----------|
| `studio/` | the Electron app (React UI, main process, tests) - **this is the product** |
| `Engine/` | `eapo-engine.exe`: the native helper the app talks to (APO install, "listen" streams, plug-in panels) |
| root `*.cpp/*.h`, `filters/`, `helpers/`, `parser/`, `Common.vcxproj` | the filter core from Equalizer APO (biquads, graphic EQ, convolution, VST host, config parser) = `Common.lib` |
| `EqualizerAPO/` | `EqualizerAPO.dll`: the APO that Windows loads for the devices that have effects |
| `deps/` | FFTW, libsndfile, muParserX (built by CI) |
| `libHybridConv-0.1.1/` | convolution library used by the filter core |

## Effects: the Windows APO, like the original Equalizer APO
Every strip is bound to one real device (a playback device or a microphone). The effects are **not** processed by the
app: `EqualizerAPO.dll` is installed on that device (`Engine/ApoSupport.cpp`, an elevated helper - one UAC prompt per
device the first time) and Windows' audio service runs it for every application that plays to / records from the device.

The app only writes config files:

    <data dir>/apo/config.txt                      generated: one block per strip
        Device: {endpoint guid}
        Include: <data dir>/apo/devices/<id>/config.txt
        ...
        Device: all
    <data dir>/apo/devices/<id>/config.txt         one per strip: Preamp (fader), channel matrix (pan / swap / phase / mono),
                                                   delay, then one line per slot (Filter, GraphicEQ, Convolution, VSTPlugin, ...)

The APO reads `config.txt` from `HKLM\SOFTWARE\EqualizerAPO\ConfigPath`, which the install step points at `<data dir>/apo`,
and reloads it whenever a file in that folder changes - so every edit in the UI is heard immediately.

## Listen
Each strip can play its processed sound on an output of your choice (`Engine/ListenStream.cpp`):
* microphone: a WASAPI capture of the microphone (what applications record, i.e. including the APO effects)
* playback device: a WASAPI **loopback** of that device (what is played to it, including the APO effects)

The signal is rendered on the chosen output (never on the loopback source itself: that would feed back). The two devices
run on different clocks, so the read speed is nudged by up to 0.4 % (linear interpolation) to keep the latency constant.
The same capture provides the strip's level meter, so meters only move while a strip is being listened to.

### ASIO (direct listen)
The **ASIO** switch next to the Listen button plays the strip directly on an ASIO driver instead of a Windows output
(`Engine/AsioDriver.*`, `ListenStream::asioLoop`). The dropdown then lists the drivers registered under
`HKLM\SOFTWARE\ASIO`, and `Strip.listenAsio` / `listenId` (= driver name) remember the choice.
* All driver calls run on one STA thread that pumps messages (most drivers are apartment threaded); the driver's own
  `bufferSwitch` callback pulls from the same ring as the WASAPI render loop and converts to the driver's sample type
  (16/24/32 bit integer, 32/64 bit float, little endian).
* The driver is asked for the source's sample rate; if it cannot run at it, the read ratio of the ring is scaled
  (`nominalRatio`), so the signal is resampled instead of playing at the wrong speed.
* The first outputs of the driver are used (a mono source plays on outputs 1 and 2). Only one ASIO stream can be open
  at a time (the callbacks have no user pointer, and most drivers accept one client); a driver reset request makes
  the app reconnect through the normal `lost` path.
* `IASIO` is declared in `AsioDriver.h` from the public driver interface; the Steinberg SDK is not needed to build.

## Plug-in panels
`Engine/PluginPanel.cpp` opens the plug-in's own window in the engine process: a thread with a message loop and a
separate `VSTPluginInstance` (the instance that processes audio lives inside Windows' audio service). The window
* is owned by the Studio window (the app passes its native handle), so it is always above it; `bringToFront` attaches to
  the foreground thread because a background process may not take the focus on its own,
* is placed next to the mouse cursor and clamped to that monitor's work area,
* receives live audio: `Engine/CaptureTap.cpp` records the strip's device (WASAPI loopback / capture) and the window's
  timer pushes it through the plug-in (`prepareForProcessing`, `process`, output discarded) so its displays move,
* is made visible with `SWP_SHOWWINDOW` as well: the engine is spawned hidden (`windowHide`), and Windows applies that
  `SW_HIDE` to the first `ShowWindow` call of the process. The engine is per-monitor DPI aware, so the cursor position,
  the monitor work area and the plug-in's pixel size agree on scaled / mixed-DPI displays,
* feeds VST2 plug-ins through `processReplacing` (like the real filter); the old accumulating `process` is empty in many plug-ins,
* reports parameter changes as `ChunkData "..."` once per second, keyed by the slot's id (`uid`) so swapping slots
  while a panel is open is safe.

## UI <-> engine
`studio/src/main/engine/NativeEngine.ts` speaks a line protocol with `eapo-engine.exe` over stdin/stdout (described at
the top of `Engine/EngineHost.cpp`). The engine is a separate process, so a crashing plug-in can not take the UI down.
Plug-in panels (`Engine/PluginPanel.cpp`) are native windows in that process; parameter changes are sent back as
`ChunkData "..."`, stored in the slot and therefore in the strip's config.

## Open items
* Nothing has been built with MSVC / run on Windows yet (see the README of `studio/`).
* `DisableProtectedAudioDG` is set during the first install (Windows refuses unsigned APOs otherwise), same as the
  original Equalizer APO installer.
* ARM64 builds were dropped with the old CI; re-add a matrix entry in `.github/workflows/build.yml` when needed.
