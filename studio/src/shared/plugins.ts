export interface VstPlugin {
  name: string // file name without extension
  path: string // file to load (for a VST3 bundle: the binary inside it)
  format: 'VST3' | 'VST2'
  folder: string // vendor / sub folder below the scanned directory ('' = directly in it)
}

/** search box of the plug-in picker: every word has to occur in the name, the folder or the format */
export function filterPlugins(plugins: VstPlugin[], query: string): VstPlugin[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return plugins
  return plugins.filter((p) => {
    const hay = `${p.name} ${p.folder} ${p.format}`.toLowerCase()
    return words.every((w) => hay.includes(w))
  })
}
