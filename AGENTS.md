# Project notes

freecode reads this file before every change. Add anything it should always remember about this project.

## Equalizer APO Studio (fork of ordinalkurdi/equalizerapo-electron)
- Electron+React app in `studio/` (npm, vitest, `npm run typecheck`), native helper in `Engine/` (MSVC only, cannot build on this Linux VM).
- `deps/fftw` (3.6k files) is sparse-checkout-excluded to stay under the workspace file limit; it is still in Git (restore with `git sparse-checkout disable`).
- Linux quirks: `studio/tests/fake-engine.cjs` must stay executable (chmod +x) or the 4 line-protocol tests fail with EACCES.
- Known pre-existing failures (not ours): one `apoStatus` shape assertion in `studio/tests/engine.test.ts`, and typecheck errors in `src/renderer/src/components/EqSection.tsx` (ChannelEq/EqBand not in shared/types).
- Each VST slot now writes `LiveMonitor on MonitorId <slot uid>` so the APO publishes that slot's *input* in `LevelTap` shared memory; plug-in panels read that tap (falls back to device capture).
