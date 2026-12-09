# Project notes

freecode reads this file before every change. Add anything it should always remember about this project.

## Equalizer APO Studio (fork of ordinalkurdi/equalizerapo-electron)
- Electron+React app in `studio/` (npm, vitest, `npm run typecheck`), native helper in `Engine/` (MSVC only, cannot build on this Linux VM).
- `deps/fftw` (3.6k files) is sparse-checkout-excluded to stay under the workspace file limit; it is still in Git (restore with `git sparse-checkout disable`).
- Linux quirks: `studio/tests/fake-engine.cjs` must stay executable (chmod +x) or the 4 line-protocol tests fail with EACCES.
- Known pre-existing failures (not ours): one `apoStatus` shape assertion in `studio/tests/engine.test.ts`, and typecheck errors in `src/renderer/src/components/EqSection.tsx` (ChannelEq/EqBand not in shared/types).
- Each VST slot now writes `LiveMonitor on MonitorId <slot uid>` so the APO publishes that slot's *input* in `LevelTap` shared memory; plug-in panels read that tap (falls back to device capture).
- Fix (plugin panels dead when Listen = off): LevelTapReader no longer reports a slot as live on the first heartbeat it sees (stale slots left in shared memory after a stream stops, e.g. Listen off). `Engine/PluginPanel.cpp` keeps a CaptureTap open on the source device as both fallback audio and the stream that keeps the APO processing, and drops back to it when the APO tap stops publishing.
- Fix (low fps in an open plug-in window): the panel never runs `process()` on its window thread. `Engine/PluginPanel.cpp` feeds live audio on a `feedThread` (below-normal priority, ~5 ms slices, `kMaxCatchUp` 50 ms per slice), while `WM_TIMER` only calls `effEditIdle`. Plug-in chunk reads moved to that thread too, so they never overlap `process()`. Keep new per-frame work off the window thread.
<<<<<<< HEAD
- Fix (still choppy visuals in analyzer/meter plug-ins): (a) feeding no longer zero-fills a slice that got less audio than it asked for — it only processes frames that really arrived and pads silence only after 250 ms without data (`lastTapData`), so the signal an analyzer sees is no longer chopped into real/silence pieces; (b) `kMinBlock` (256 frames) buffers host-sized blocks instead of ~240-frame slivers every few ms, cutting per-callback FFT work; (c) panels now call `timeBeginPeriod(1)` (refcounted, dynamic winmm load) while any is open, because Windows coalesces the timers plug-in editors animate from; (d) panel window has `WS_CLIPCHILDREN` and skips `WM_ERASEBKGND` once the editor child exists (no black flash behind repaints).
=======
>>>>>>> 3ab0db3f16fa0927b177acc32ff7cb61f6ca58e1
