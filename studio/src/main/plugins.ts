import { closeSync, existsSync, openSync, readSync, readdirSync, statSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { basename, delimiter, join, relative } from 'node:path'
import type { VstPlugin } from '../shared/plugins'

// ---- reading the PE header: 64 bit? exports a VST entry point? -----------------------------------------------

export interface PeInfo {
  machine: number
  exports: string[]
}

const readAt = (fd: number, pos: number, len: number): Buffer => {
  const buf = Buffer.alloc(len)
  const n = readSync(fd, buf, 0, len, pos)
  return n < len ? buf.subarray(0, n) : buf
}

/** Machine type and exported function names of a DLL (null if it is not a PE file). Reads only a few small pieces. */
export function readPe(file: string): PeInfo | null {
  let fd = -1
  try {
    fd = openSync(file, 'r')
    const head = readAt(fd, 0, 4096)
    if (head.length < 0x40 || head.readUInt16LE(0) !== 0x5a4d) return null // 'MZ'
    const pe = head.readUInt32LE(0x3c)
    const coff = pe + 4
    if (pe + 24 > head.length || head.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null
    const machine = head.readUInt16LE(coff)
    const sections = head.readUInt16LE(coff + 2)
    const optSize = head.readUInt16LE(coff + 16)
    const opt = coff + 20
    const magic = head.readUInt16LE(opt)
    const dirOffset = opt + (magic === 0x20b ? 112 : 96)
    if (dirOffset + 8 > head.length) return { machine, exports: [] }
    const exportRva = head.readUInt32LE(dirOffset)
    if (!exportRva) return { machine, exports: [] }

    const secTable = opt + optSize
    const toFile = (rva: number): number => {
      for (let i = 0; i < sections; i++) {
        const s = secTable + i * 40
        if (s + 40 > head.length) break
        const va = head.readUInt32LE(s + 12)
        const rawSize = head.readUInt32LE(s + 16)
        const rawPtr = head.readUInt32LE(s + 20)
        const virt = head.readUInt32LE(s + 8)
        if (rva >= va && rva < va + Math.max(rawSize, virt)) return rawPtr + (rva - va)
      }
      return -1
    }

    const dirPos = toFile(exportRva)
    if (dirPos < 0) return { machine, exports: [] }
    const dir = readAt(fd, dirPos, 40)
    const count = Math.min(dir.readUInt32LE(24), 4096)
    const namesPos = toFile(dir.readUInt32LE(32))
    if (namesPos < 0 || count === 0) return { machine, exports: [] }
    const rvas = readAt(fd, namesPos, count * 4)
    const exports: string[] = []
    for (let i = 0; i + 4 <= rvas.length; i += 4) {
      const p = toFile(rvas.readUInt32LE(i))
      if (p < 0) continue
      const s = readAt(fd, p, 48)
      const end = s.indexOf(0)
      exports.push(s.toString('latin1', 0, end < 0 ? s.length : end))
    }
    return { machine, exports }
  } catch {
    return null
  } finally {
    if (fd >= 0) closeSync(fd)
  }
}

const is64Bit = (machine: number): boolean => machine === 0x8664 || machine === 0xaa64 // x64 / ARM64

// ---- where plug-ins live ------------------------------------------------------------------------------------------

export interface ScanDirs {
  vst3: string[]
  vst2: string[]
}

/** the standard installation folders (+ the custom VST2 folder many installers register) */
export function defaultDirs(extraVst2: string[] = []): ScanDirs {
  const env = process.env
  const pf = env['ProgramFiles'] ?? 'C:\\Program Files'
  const common = env['CommonProgramFiles'] ?? join(pf, 'Common Files')
  const local = env['LOCALAPPDATA']
  return {
    vst3: [join(common, 'VST3'), ...(local ? [join(local, 'Programs', 'Common Files', 'VST3')] : [])],
    vst2: [
      join(pf, 'VSTPlugins'),
      join(pf, 'Steinberg', 'VSTPlugins'),
      join(common, 'VST2'),
      join(common, 'Steinberg', 'VST2'),
      join(common, 'VSTPlugins'),
      ...extraVst2
    ]
  }
}

/** HKLM\SOFTWARE\VST\VSTPluginsPath: the folder that VST2 installers register */
export function registeredVst2Dirs(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([])
  return new Promise((resolve) => {
    execFile('reg', ['query', 'HKLM\\SOFTWARE\\VST', '/v', 'VSTPluginsPath'], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      if (err) return resolve([])
      const m = /VSTPluginsPath\s+REG_\w+\s+(.+)/.exec(String(stdout))
      resolve(m ? [m[1].trim()] : [])
    })
  })
}

// ---- scanning -------------------------------------------------------------------------------------------------------

const safeList = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}
const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}

function scanVst3(root: string, dir: string, depth: number, out: VstPlugin[]): void {
  for (const entry of safeList(dir)) {
    const full = join(dir, entry)
    const folder = relative(root, dir).replace(/\\/g, '/')
    if (entry.toLowerCase().endsWith('.vst3')) {
      let binary = full
      if (isDir(full)) {
        // bundle: <name>.vst3/Contents/x86_64-win/<name>.vst3
        const arch = join(full, 'Contents', 'x86_64-win')
        const inner = safeList(arch).find((f) => f.toLowerCase().endsWith('.vst3'))
        if (!inner) continue
        binary = join(arch, inner)
      }
      const pe = readPe(binary)
      if (!pe || !is64Bit(pe.machine)) continue
      out.push({ name: basename(entry).replace(/\.vst3$/i, ''), path: binary, format: 'VST3', folder })
    } else if (depth > 0 && isDir(full)) {
      scanVst3(root, full, depth - 1, out) // vendor folders
    }
  }
}

function scanVst2(root: string, dir: string, depth: number, out: VstPlugin[]): void {
  for (const entry of safeList(dir)) {
    const full = join(dir, entry)
    if (entry.toLowerCase().endsWith('.dll')) {
      const pe = readPe(full)
      // a VST2 plug-in exports VSTPluginMain (or main)
      if (!pe || !is64Bit(pe.machine) || !pe.exports.some((n) => n === 'VSTPluginMain' || n === 'main')) continue
      out.push({ name: entry.replace(/\.dll$/i, ''), path: full, format: 'VST2', folder: relative(root, dir).replace(/\\/g, '/') })
    } else if (depth > 0 && isDir(full)) {
      scanVst2(root, full, depth - 1, out)
    }
  }
}

/** All 64 bit VST3 and VST2 plug-ins in the given folders, sorted by name. */
export function scanPlugins(dirs: ScanDirs): VstPlugin[] {
  const found: VstPlugin[] = []
  for (const d of dirs.vst3) if (existsSync(d)) scanVst3(d, d, 2, found)
  for (const d of dirs.vst2) if (existsSync(d)) scanVst2(d, d, 3, found)
  const seen = new Set<string>()
  return found
    .filter((p) => {
      const key = p.path.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.format.localeCompare(b.format))
}

/** sample list for the demo engine (no plug-ins on the machine the UI is developed on) */
export const demoPlugins = (): VstPlugin[] =>
  [
    ['FabFilter Pro-Q 3', 'VST3', 'FabFilter'],
    ['FabFilter Pro-C 2', 'VST3', 'FabFilter'],
    ['Ozone 11 Equalizer', 'VST3', 'iZotope'],
    ['ReaComp', 'VST3', 'Cockos'],
    ['TDR Nova', 'VST3', 'Tokyo Dawn Labs'],
    ['Voxengo SPAN', 'VST2', ''],
    ['Compressor', 'VST3', 'Steinberg']
  ].map(([name, format, folder]) => ({
    name,
    format: format as 'VST3' | 'VST2',
    folder,
    path: `C:\\Program Files\\Common Files\\VST3\\${folder ? folder + '\\' : ''}${name}.vst3`
  }))

/** folders from the environment (semicolon separated), for tests and unusual setups: EAPO_VST3_DIRS / EAPO_VST2_DIRS */
export const envDirs = (): ScanDirs | null => {
  const v3 = process.env['EAPO_VST3_DIRS']
  const v2 = process.env['EAPO_VST2_DIRS']
  if (!v3 && !v2) return null
  return { vst3: (v3 ?? '').split(delimiter).filter(Boolean), vst2: (v2 ?? '').split(delimiter).filter(Boolean) }
}
