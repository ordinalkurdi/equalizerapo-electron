# Equalizer APO Studio

A mixer-style audio effects app for Windows, in a single Electron application: every output gets its own **virtual
device** with an effect chain, every microphone its own chain too - with built-in parametric EQ, graphic EQ, convolution,
VST plug-ins (with their own panels), presets and meters. No Device Selector, no separate editor.

![UI](docs/studio-ui.png)

* **App:** [`studio/`](studio/README.md) (Electron + React + TypeScript)
* **How it fits together:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
* **Virtual audio driver:** [`Driver/EapoVad/`](Driver/EapoVad/README.md)

## Build
GitHub Actions (`.github/workflows/build.yml`): job `engine` builds `eapo-engine.exe` + `EqualizerAPO.dll`,
job `studio` runs the tests and builds the installer (artifact `EqualizerAPO-Studio-x64`).
The driver has its own manual workflow (`driver.yml`, unsigned).

Develop the UI on any OS without Windows or the driver: `cd studio && npm install && npm run dev -- --mock --demo`.

## Credits and license
The audio filter core is taken from [Equalizer APO](https://sourceforge.net/projects/equalizerapo/) by Jonas Thedering
and contributors (GPL, see `License.txt`). The virtual audio driver is derived from Microsoft's SysVAD sample (MS-PL,
see `Driver/EapoVad/LICENSE.SysVAD-MS-PL.txt`). This project is distributed under the same GPL terms as Equalizer APO.
