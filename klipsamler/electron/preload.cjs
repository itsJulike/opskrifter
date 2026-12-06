/** Broen mellem brugerfladen og pc-appens videomotor (window.klipNative). */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listeners = new Map();
ipcRenderer.on('export-progress', (_e, jobId, p) => listeners.get(jobId)?.(p));
let updateListener = null;
ipcRenderer.on('update-state', (_e, s) => updateListener?.(s));

contextBridge.exposeInMainWorld('klipNative', {
  platform: process.platform,
  /** Stien til en fil, brugeren har valgt eller trukket ind ('' hvis den ikke findes på disken). */
  pathFor: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  /** Skriver en fil uden sti (fx fra en ZIP) til en midlertidig fil og returnerer stien. */
  materialize: async (file) => {
    const id = await ipcRenderer.invoke('temp-open', file.name);
    const CHUNK = 32 * 1024 * 1024;
    for (let pos = 0; pos < file.size; pos += CHUNK) {
      await ipcRenderer.invoke('temp-write', id, await file.slice(pos, pos + CHUNK).arrayBuffer());
    }
    return ipcRenderer.invoke('temp-close', id);
  },
  probe: (path) => ipcRenderer.invoke('probe', path),
  hardware: () => ipcRenderer.invoke('hardware'),
  chooseFolder: (suggested) => ipcRenderer.invoke('choose-folder', suggested),
  openFolder: (dir) => ipcRenderer.invoke('open-folder', dir),
  exportGroups: (jobId, job, onProgress) => {
    listeners.set(jobId, onProgress);
    return ipcRenderer.invoke('export-start', jobId, job).finally(() => listeners.delete(jobId));
  },
  cancel: (jobId) => ipcRenderer.invoke('export-cancel', jobId),
  /** Opdateringer: nuværende tilstand, og besked når den ændrer sig. */
  updateState: () => ipcRenderer.invoke('update-state'),
  onUpdate: (fn) => {
    updateListener = fn;
  },
  installUpdate: () => ipcRenderer.invoke('update-install'),
  openUpdatePage: () => ipcRenderer.invoke('update-open-page'),
});
