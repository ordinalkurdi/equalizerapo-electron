# Equalizer APO Studio

A mixer-style audio effects app for Windows in a single Electron application. Every playback device and every microphone
gets its own strip with 10 effect slots - parametric EQ, graphic EQ, convolution, VST plug-ins (with their own panels),
channel tools, presets, meters - and you can **listen** to any strip on an output of your choice.
The effects are applied through the **Windows APO**, exactly like in the original Equalizer APO. No separate Device
Selector, no separate editor, no virtual audio driver.

![UI](docs/studio-ui.png)

* **App:** [`studio/`](studio/README.md) (Electron + React + TypeScript)
* **How it fits together:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

## Build
GitHub Actions (`.github/workflows/build.yml`): job `engine` builds `eapo-engine.exe` + `EqualizerAPO.dll`,
job `studio` runs the tests and builds the installer (artifact `EqualizerAPO-Studio-x64`).

Develop the UI on any OS without Windows: `cd studio && npm install && npm run dev -- --mock --demo`.

## Credits and license
The audio filter core and the APO are taken from [Equalizer APO](https://sourceforge.net/projects/equalizerapo/) by
Jonas Thedering and contributors (GPL, see `License.txt`). This project is distributed under the same GPL terms.
