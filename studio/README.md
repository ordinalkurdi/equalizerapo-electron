# Equalizer APO Studio (Electron)

One application, everything built in: a mixer strip per playback device or microphone, 10 effect slots per strip with
built-in editors (parametric EQ with response graph, 31-band graphic EQ, preamp, delay, convolution, VST plug-in,
channel mix, custom lines), presets, and a **Listen** output. No Device Selector, no separate Editor, no virtual driver:
the effects run through the Windows APO, like in the original Equalizer APO.

![UI](../docs/studio-ui.png)

## How it works
    Electron UI (React)  <-- IPC -->  main process  <-- stdin/stdout lines -->  eapo-engine.exe (C++)
                                           |                                      |-- installs EqualizerAPO.dll on a device (elevated helper)
                                           |                                      |-- "listen" streams (WASAPI capture / loopback -> output)
                                           `-- writes <data dir>/apo/*.txt        `-- VST plug-in panels (native windows)
                                                       ^
                                      EqualizerAPO.dll (in Windows' audio service) reads these configs and processes the audio

* `src/shared`    data model, `config.txt` writer (`configWriter.ts`), filter response maths for the graphs (`dsp.ts`)
* `src/main`      window, persistence (`store.ts`), applying strips to devices (`controller.ts`),
                  engines: `NativeEngine` (talks to eapo-engine.exe) and `MockEngine` (fake devices, for development)
* `src/renderer`  the React UI
* `../Engine/EngineHost.cpp`  the native helper; protocol described at the top of that file
* The helper is a separate process, so a crashing VST plug-in can not take the UI down.

## The window (FL Studio mixer layout)
* **Left:** a row of strips - number, vertical name (double-click = rename), level meter, enable LED, **pan knob**,
  swap L/R, invert phase, fader, mute, mono, delay (click = set, right-click = on/off). Top bar: `+` adds a strip,
  preset selector + Save, Delete.
* **Right:** title bar with window buttons (the window is frameless), the **device selector** (playback devices and
  microphones) with a delay button, the **10 effect slots**, and the **Listen** output.
* **Slots:** click the name to choose the effect, the triangle opens the built-in editor. The **round button** at the right
  of a VST slot **opens the plug-in's own panel** (a native window in the helper process); parameter changes are saved
  into the slot (`ChunkData "..."`) and therefore into the strip's config and heard immediately.
* **Choosing a plug-in:** click a slot name to open the picker: a search box, the built-in effects and every **installed VST
  plug-in** (VST3 and VST2, 64 bit) with a `Rescan` link and `Browse for a plug-in file...`. The list comes from the
  standard folders - VST3: `%CommonProgramFiles%\VST3` and `%LOCALAPPDATA%\Programs\Common Files\VST3` (also vendor
  sub folders and `.vst3` bundles); VST2: `%ProgramFiles%\VSTPlugins`, `%ProgramFiles%\Steinberg\VSTPlugins`,
  `%CommonProgramFiles%\VST2` / `Steinberg\VST2` and the folder registered in `HKLM\SOFTWARE\VST\VSTPluginsPath`.
  Files are checked by reading their PE header (must be 64 bit; a VST2 DLL must export `VSTPluginMain` or `main`), so helper
  DLLs in those folders do not show up. The result is cached; `Rescan` scans again.
* **Clear a slot:** the `-` button at the right of a filled slot (it also closes the plug-in's panel).
* **Right-click a slot:** open the plug-in panel (or the editor), enable / disable, replace, clear, move up / down.
* **Reorder slots:** drag a slot onto another one and they swap (onto an empty slot = move). Open plug-in panels and
  editors follow their slot, because slots are identified by an id and not by their position.
* **Plug-in panels:** the window is *owned* by the Studio window (so it always stays in front of it), opens next to the
  mouse cursor (kept on that monitor) and is brought to the front even though it belongs to another process.
  While a panel is open the engine records the strip's device (loopback for a playback device, the microphone itself for an
  input) and feeds that signal through the panel's plug-in instance, so meters, analyzers and level displays inside the
  plug-in react to the sound. The output of that instance is discarded - it is only for the display. Notes: the signal
  is what the device carries after the APO chain (so a compressor sees already compressed sound), and the microphone
  indicator of Windows is on while a panel for a microphone strip is open.
* **Listen:** play the strip's processed sound on any output - for a microphone that is "listen to this device",
  for a playback device it mirrors what is played to it (loopback). Not the device itself (feedback). The strip meter moves
  while listening.

## Applying effects to a device
There are two ways to apply a strip: choosing a device does it automatically, and the **Apply to APO** button above the
hint re-applies the selected strip at any time (useful after a driver update, a repair, or when a device came back with a
new endpoint id). Both wait for the elevated helper and verify the result; if you decline the administrator prompt the
error stays in the hint line and the effects are not marked as applied.

On startup the app re-applies **every** saved strip to its device (same as the button, one device after the other) before
it resumes the Listen streams, so effects come back even if Windows repaired the audio stack in between. Endpoints that
are already installed only get a status check, so a normal start shows no prompt; one refused device does not stop the
others. Turn this off with **Auto-apply on start** in the status bar (saved in `studio.json`); the configs are still
written, only installing / repairing is skipped.

Choosing a device makes the helper start an **elevated process** (UAC prompt, first time per device): it registers
`EqualizerAPO.dll`, turns off the protected audiodg (required for unsigned APOs), installs the APO on that device, points
`HKLM\SOFTWARE\EqualizerAPO\ConfigPath` at `<data dir>\apo`, gives LOCAL SERVICE read access and restarts the audio
service. Later selections only check the status.

* `<data dir>\apo\config.txt` is generated: one `Device: {guid}` + `Include: ...\config.txt` block per strip, so every
  device has its own settings. Changes are picked up live (the APO watches that folder).
* Applications that were already playing / recording must be restarted once after the first install.
* Removing a strip stops its effect (its block disappears); the APO stays registered on the device. To remove it
  completely run `eapo-engine.exe --apo uninstall <endpointId>`.
* Data dir: `%APPDATA%\Equalizer APO Studio\data` (`studio.json`, `presets\`, `apo\`).

## Develop (any OS)
    cd studio
    npm install
    npm run dev -- --mock --demo     # fake devices + sample strips
    npm test                         # unit tests (config writer, DSP, engine protocol, controller, store)
    npm run typecheck

Command line options of the app: `--mock` (fake engine), `--demo` (sample strips if the data dir is empty),
`--data-dir=<dir>`, `--screenshot=<file.png>` (render, save, quit), `--eval=<js>` (run JS before the screenshot).

## Build the installer
CI does it: the `studio` job in `.github/workflows/build.yml` downloads the artifact `engine-x64` (`eapo-engine.exe`,
`EqualizerAPO.dll`, FFTW, libsndfile), runs tests + typecheck and `electron-builder` (NSIS, x64) -> artifact
`EqualizerAPO-Studio-x64`. Locally (Windows): copy those files into `studio/engine-bin/`, then `npm run dist`.

## Not done yet
* **Nothing in the native helper has ever been built with MSVC or run on Windows** (APO install, listen streams, plug-in
  panels). The UI, config generation and the protocol are tested.
* Meters only move while a strip is being listened to.
* Uninstalling the Studio does not remove the APO from the devices.
