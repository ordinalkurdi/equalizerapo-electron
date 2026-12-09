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
- FPS fix #2 (plug-in editor itself crawling): the panel window used `SetTimer` + `WM_TIMER` for `effEditIdle`, which Windows throttles/coalesces while the editor paints, and the window class erased the client area (BLACK_BRUSH, no `WS_CLIPCHILDREN`) so every frame flashed black first. Now: `WM_ERASEBKGND` returns 1 (client is painted once after create and on `WM_SIZE`), style has `WS_CLIPCHILDREN`, and the message loop waits on a high-resolution waitable timer (`MsgWaitForMultipleObjectsEx`, ~8 ms) that calls `poll()` (effEditIdle) directly. Electron side: `disable-features=CalculateNativeWinOcclusion` + `backgroundThrottling: false` so the Studio window is not throttled by the native panel on top of it.
- Run tests with `npx vitest run --reporter=default --reporter=junit --outputFile.junit=test-results/junit.xml` from `studio/`; `chmod +x tests/fake-engine.cjs` first (or 4 protocol tests fail with EACCES).
