import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readPe, scanPlugins } from '../src/main/plugins'
import { filterPlugins, type VstPlugin } from '../src/shared/plugins'

/** a minimal but valid PE file: one section with an export table containing `exports` */
function makePe(machine: number, exports: string[] = [], pe32plus = true): Buffer {
  const secVA = 0x1000
  const secRaw = 0x400
  const names = exports.map((n) => Buffer.from(n + '\0', 'latin1'))
  const dirSize = 40
  let off = dirSize + exports.length * 4
  const section = Buffer.alloc(off + names.reduce((s, b) => s + b.length, 0) + 16)
  section.writeUInt32LE(exports.length, 24) // NumberOfNames
  section.writeUInt32LE(secVA + dirSize, 32) // AddressOfNames
  names.forEach((b, i) => {
    section.writeUInt32LE(secVA + off, dirSize + i * 4)
    b.copy(section, off)
    off += b.length
  })
  const head = Buffer.alloc(secRaw)
  head.write('MZ', 0, 'latin1')
  head.writeUInt32LE(0x80, 0x3c)
  head.write('PE\0\0', 0x80, 'latin1')
  const coff = 0x84
  const optSize = pe32plus ? 240 : 224
  head.writeUInt16LE(machine, coff)
  head.writeUInt16LE(1, coff + 2)
  head.writeUInt16LE(optSize, coff + 16)
  const opt = coff + 20
  head.writeUInt16LE(pe32plus ? 0x20b : 0x10b, opt)
  if (exports.length) {
    head.writeUInt32LE(secVA, opt + (pe32plus ? 112 : 96))
    head.writeUInt32LE(section.length, opt + (pe32plus ? 116 : 100))
  }
  const sec = opt + optSize
  head.write('.edata', sec, 'latin1')
  head.writeUInt32LE(section.length, sec + 8)
  head.writeUInt32LE(secVA, sec + 12)
  head.writeUInt32LE(section.length, sec + 16)
  head.writeUInt32LE(secRaw, sec + 20)
  return Buffer.concat([head, section])
}

const X64 = 0x8664
const X86 = 0x14c

describe('readPe', () => {
  it('reads the machine type and the export names (PE32+ and PE32)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-'))
    writeFileSync(join(dir, 'a.dll'), makePe(X64, ['VSTPluginMain', 'Other']))
    writeFileSync(join(dir, 'b.dll'), makePe(X86, ['main'], false))
    expect(readPe(join(dir, 'a.dll'))).toEqual({ machine: X64, exports: ['VSTPluginMain', 'Other'] })
    expect(readPe(join(dir, 'b.dll'))).toEqual({ machine: X86, exports: ['main'] })
  })
  it('returns null for files that are not DLLs, and no exports for a DLL without an export table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pe-'))
    writeFileSync(join(dir, 'x.dll'), Buffer.from('this is not a dll at all'))
    writeFileSync(join(dir, 'y.dll'), makePe(X64))
    expect(readPe(join(dir, 'x.dll'))).toBeNull()
    expect(readPe(join(dir, 'y.dll'))).toEqual({ machine: X64, exports: [] })
    expect(readPe(join(dir, 'missing.dll'))).toBeNull()
  })
})

describe('scanPlugins', () => {
  it('finds 64 bit VST3 (files and bundles) and VST2 plug-ins and skips everything else', () => {
    const root = mkdtempSync(join(tmpdir(), 'vst-'))
    const v3 = join(root, 'VST3')
    const v2 = join(root, 'VSTPlugins')
    mkdirSync(join(v3, 'Vendor'), { recursive: true })
    mkdirSync(join(v3, 'Bundle.vst3', 'Contents', 'x86_64-win'), { recursive: true })
    mkdirSync(join(v3, 'Empty.vst3'), { recursive: true })
    mkdirSync(join(v2, 'sub'), { recursive: true })
    writeFileSync(join(v3, 'Vendor', 'Good.vst3'), makePe(X64))
    writeFileSync(join(v3, 'Old32.vst3'), makePe(X86))
    writeFileSync(join(v3, 'Bundle.vst3', 'Contents', 'x86_64-win', 'Bundle.vst3'), makePe(X64))
    writeFileSync(join(v3, 'readme.txt'), 'hello')
    writeFileSync(join(v2, 'Synth.dll'), makePe(X64, ['VSTPluginMain']))
    writeFileSync(join(v2, 'Helper.dll'), makePe(X64, ['SomethingElse'])) // a dependency, not a plug-in
    writeFileSync(join(v2, 'Legacy.dll'), makePe(X64, ['main']))
    writeFileSync(join(v2, 'X86.dll'), makePe(X86, ['VSTPluginMain']))
    writeFileSync(join(v2, 'broken.dll'), Buffer.from('junk'))
    writeFileSync(join(v2, 'sub', 'Deep.dll'), makePe(X64, ['VSTPluginMain']))

    const list = scanPlugins({ vst3: [v3, join(root, 'does-not-exist')], vst2: [v2] })
    expect(list.map((p) => `${p.format} ${p.name} [${p.folder}]`)).toEqual([
      'VST3 Bundle []',
      'VST2 Deep [sub]',
      'VST3 Good [Vendor]',
      'VST2 Legacy []',
      'VST2 Synth []'
    ])
    // a bundle is loaded through its binary
    expect(list[0].path).toBe(join(v3, 'Bundle.vst3', 'Contents', 'x86_64-win', 'Bundle.vst3'))
  })
  it('the same folder twice gives every plug-in once', () => {
    const root = mkdtempSync(join(tmpdir(), 'vst-'))
    writeFileSync(join(root, 'One.vst3'), makePe(X64))
    expect(scanPlugins({ vst3: [root, root], vst2: [] })).toHaveLength(1)
  })
})

describe('filterPlugins', () => {
  const list: VstPlugin[] = [
    { name: 'FabFilter Pro-Q 3', path: 'a', format: 'VST3', folder: 'FabFilter' },
    { name: 'ReaComp', path: 'b', format: 'VST3', folder: 'Cockos' },
    { name: 'Voxengo SPAN', path: 'c', format: 'VST2', folder: '' }
  ]
  it('every word has to match name, folder or format, in any case', () => {
    expect(filterPlugins(list, '')).toHaveLength(3)
    expect(filterPlugins(list, 'pro q').map((p) => p.path)).toEqual(['a'])
    expect(filterPlugins(list, 'COCKOS').map((p) => p.path)).toEqual(['b'])
    expect(filterPlugins(list, 'vst2').map((p) => p.path)).toEqual(['c'])
    expect(filterPlugins(list, 'vst3 reacomp').map((p) => p.path)).toEqual(['b'])
    expect(filterPlugins(list, 'nothing')).toEqual([])
  })
})
