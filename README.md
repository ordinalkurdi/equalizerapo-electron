# Equalizer APO Studio

A mixer-style audio effects app for Windows. Add a strip for a speaker, headphone output or microphone, load effects
into its slots, and they apply to every app that uses that device.

Effects run inside Windows through an **APO** (Audio Processing Object) based on
[Equalizer APO](https://sourceforge.net/projects/equalizerapo/). The app installs it on devices itself, so you don't
need the separate Device Selector or Configuration Editor, and no virtual audio driver is required.

![UI](docs/studio-ui.png)

## Features

- **Mixer strips** for outputs and microphones, with volume (dB), reset, mute, bypass and level meters
- **Effect slots** that you can add, remove, reorder, disable and edit
- **Built-in effects:** preamp, parametric EQ, 31-band graphic EQ, noise suppression (RNNoise), delay,
  convolution, channel mix and custom Equalizer APO config lines
- **VST2 and VST3 plug-ins** with their own editor windows
- **Presets** for a strip's effects: save, load and remove
- **Listen** to a strip on an output of your choice
- **Automatic APO installation** that checks Windows really loads the effect, and tries other install slots if not
- **Settings:** Modern or Classic theme, start with Windows, apply effects on start
- Single running instance

## Install

1. Run the installer.
2. Restart the PC when asked.
3. Open the app, press **+** to add a strip and choose its device.
4. Add effects, then press **Apply to APO** and allow the administrator prompt.

Audio cuts out briefly while a device is being installed. It can take longer if several install slots have to be tried.

### What the app changes on your system

- Registers `EqualizerAPO.dll` and adds it to the devices you apply it to.
- Disables protected audio device graph isolation (`DisableProtectedAudioDG`), which the APO needs to load.
- If a device loads the effect in no slot, temporarily removes other audio effects on **that device** and tries again.
  They are put back if this doesn't help. If it does help, they stay removed.
- If Equalizer APO is already installed, its registered DLL is used and its config folder is pointed to this app.

## Troubleshooting

| Problem | What to try |
|---|---|
| No change in sound | Check that Windows plays through the same device as the strip, then restart the player or the PC. ASIO and exclusive mode bypass the effects. |
| Noise suppression does nothing | It works only when the device runs at **48000 Hz**. |
| Words get cut off | Lower the noise suppression **voice threshold** or raise the hold time. |
| Effects stopped after a driver update | Press **Apply to APO** again. |
| Sound stopped | Run `Restart-Service audiosrv -Force` in an administrator PowerShell. |

Files:

- Settings, presets and device configs: `%APPDATA%\Equalizer APO Studio\data`
- APO log: `C:\Windows\ServiceProfiles\LocalService\AppData\Local\Temp\EqualizerAPO.log`

## Development

| Path | Contents |
|---|---|
| `studio/` | The app (Electron, React, TypeScript). See [`studio/README.md`](studio/README.md). |
| `Engine/` | `eapo-engine.exe`: devices, APO installation, plug-in windows |
| `EqualizerAPO/`, `filters/` | The APO DLL and audio filters |
| `third_party/rnnoise/` | Noise suppression library |

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for how the parts fit together.

Work on the UI without the Windows engine:

```bash
cd studio
npm ci
npm run dev -- --mock --demo
```

Checks:

```bash
npm test
npm run typecheck
```

### Building

GitHub Actions (`.github/workflows/build.yml`) builds `eapo-engine.exe` and `EqualizerAPO.dll`, runs the app's tests
and type check, and produces the Windows x64 installer.

The app version is in `studio/package.json` and `studio/package-lock.json`. Change it with
`npm version <number> --no-git-tag-version` inside `studio/`, not with find and replace.

## Credits and license

- The audio filter core and APO come from [Equalizer APO](https://sourceforge.net/projects/equalizerapo/) by
  Jonas Thedering and contributors.
- Noise suppression uses [RNNoise](https://github.com/xiph/rnnoise), as bundled in
  [noise-suppression-for-voice](https://github.com/werman/noise-suppression-for-voice). See
  [`third_party/rnnoise/COPYING`](third_party/rnnoise/COPYING).

This project is distributed under the GPL, see [`License.txt`](License.txt).
