import { contextBridge, ipcRenderer } from 'electron'
import type { StudioApi } from '../shared/types'

const on = <T extends unknown[]>(channel: string, cb: (...a: T) => void): (() => void) => {
  const h = (_e: unknown, ...a: unknown[]): void => cb(...(a as T))
  ipcRenderer.on(channel, h)
  return () => ipcRenderer.removeListener(channel, h)
}

const api: StudioApi = {
  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (s) => ipcRenderer.invoke('state:save', s),
  devices: () => ipcRenderer.invoke('devices'),
  status: () => ipcRenderer.invoke('status'),
  assign: (s) => ipcRenderer.invoke('assign', s),
  listen: (s) => ipcRenderer.invoke('listen', s),
  asioDrivers: () => ipcRenderer.invoke('asioDrivers'),
  listenVolume: (id, db) => ipcRenderer.invoke('listenVolume', id, db),
  release: (id) => ipcRenderer.invoke('release', id),
  presets: () => ipcRenderer.invoke('presets'),
  savePreset: (n, s) => ipcRenderer.invoke('preset:save', n, s),
  deletePreset: (n) => ipcRenderer.invoke('preset:delete', n),
  getAutoStart: () => ipcRenderer.invoke('autostart:get'),
  setAutoStart: (on) => ipcRenderer.invoke('autostart:set', on),
  setLanguage: (language) => ipcRenderer.invoke('language:set', language),
  openDataFolder: () => ipcRenderer.invoke('data:open'),
  loadPreset: (n) => ipcRenderer.invoke('preset:load', n),
  pickFile: (k) => ipcRenderer.invoke('pickFile', k),
  plugins: (rescan) => ipcRenderer.invoke('plugins', !!rescan),
  openPanel: (req) => ipcRenderer.invoke('panel:open', req),
  closePanel: (id, slotKey) => ipcRenderer.invoke('panel:close', id, slotKey),
  windowControl: (a) => ipcRenderer.invoke('window:control', a),
  onLevels: (cb) => on('levels', cb),
  onStatus: (cb) => on('status', cb),
  onMessage: (cb) => on('message', cb),
  onDevices: (cb) => on('devices', cb),
  onPanelState: (cb) => on('panel:state', cb),
  onPanelClosed: (cb) => on('panel:closed', cb)
}

contextBridge.exposeInMainWorld('studio', api)
