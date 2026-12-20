#!/usr/bin/env node
// Stands in for eapo-engine.exe: speaks the same line protocol (see Engine/EngineHost.cpp)
const rl = require('readline').createInterface({ input: process.stdin })
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n')
rl.on('line', (line) => {
  const [id, cmd, ...a] = line.split('\t')
  const n = Number(id)
  if (cmd === 'devices') out({ id: n, ok: true, devices: [{ id: 'o1', name: 'Speakers', kind: 'output' }, { id: 'o2', name: 'Headphones', kind: 'output' }, { id: 'i1', name: 'Mic', kind: 'input' }] })
  else if (cmd === 'listenvolume') out({ id: n, ok: true, gain: Number(a[1]) })
  else if (cmd === 'asiodrivers') out({ id: n, ok: true, drivers: ['Fake ASIO'] })
  else if (cmd === 'apostatus') out({ id: n, ok: true, registered: true, audioDgOk: true, installed: a[0] === 'installed', configPath: 'C:\\cfg' })
  else if (cmd === 'apoinstall') out(a[0] === 'refused' ? { id: n, ok: false, error: 'Administrator permission is needed' } : { id: n, ok: true })
  else if (cmd === 'apouninstall') out({ id: n, ok: true })
  else if (cmd === 'listen') {
    // listen <stripId> <sourceId> <sourceIsCapture> <targetId> <latencyMs> <backend>
    if (a[5] === 'asio' && a[3] === 'missing-driver') return out({ id: n, ok: false, error: 'The ASIO driver \"missing-driver\" is not installed' })
    if (a[1] === a[3] && a[2] === '0' && a[5] !== 'asio') return out({ id: n, ok: false, error: 'Choose a different output than the device itself (that would feed back).' })
    out({ id: n, ok: true })
    out({ event: 'levels', v: { [a[0]]: 0.5 } })
    if (a[0] === 'lost-me') out({ event: 'lost', stripId: a[0] })
  } else if (cmd === 'unlisten') out({ id: n, ok: true })
  else if (cmd === 'panel') {
    // panel <stripId> <slotKey> <library> <extra> <owner> <sourceId> <sourceIsCapture> <listenId>
    if (!a[2]) return out({ id: n, ok: false, error: 'No plug-in file selected.' })
    out({ id: n, ok: true })
    out({ event: 'panel', stripId: a[0], slot: a[1], extra: `ChunkData "abc" owner=${a[4]} source=${a[5]} capture=${a[6]}` })
    out({ event: 'panelClosed', stripId: a[0], slot: a[1] })
  } else if (cmd === 'closepanel') out({ id: n, ok: true })
  else if (cmd === 'quit') process.exit(0)
  else out({ id: n, ok: false, error: 'unknown command: ' + cmd })
})
