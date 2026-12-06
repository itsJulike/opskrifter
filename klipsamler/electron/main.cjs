/** Klipsamler til pc: samme brugerflade som webappen, men med den rigtige FFmpeg. */
const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const engine = require('./engine.cjs');
const { setupUpdates } = require('./updater.cjs');

const jobs = new Map();
const tempFiles = new Map();
let tempDir = null;
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 600,
    title: 'Klipsamler',
    backgroundColor: '#0d0e11',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'), process.env.KLIPSAMLER_TEST ? { query: { debug: '1' } } : undefined);
  // Links (fx til Snapchat) åbnes i den almindelige browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:')) {
      e.preventDefault();
      if (/^https?:/.test(url)) void shell.openExternal(url);
    }
  });
  // Siden beder om at blive (der er klip indlæst): spørg, i stedet for at lukke stille.
  win.webContents.on('will-prevent-unload', (e) => {
    if (process.env.KLIPSAMLER_TEST) return e.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Luk', 'Bliv'],
      defaultId: 1,
      cancelId: 1,
      title: 'Klipsamler',
      message: 'Vil du lukke Klipsamler?',
      detail: 'Klippene er stadig indlæst, og en eksport, der kører, bliver stoppet.',
    });
    if (choice === 0) e.preventDefault();
  });
}

app.whenReady().then(() => {
  ipcMain.handle('probe', async (_e, file) => {
    const info = await engine.probe(file);
    const thumb = info.hasVideo ? await engine.thumbnail(file, info.duration ? Math.min(0.5, info.duration * 0.1) : 0) : null;
    return { ...info, thumb };
  });

  ipcMain.handle('hardware', () => engine.detectHardware());

  ipcMain.handle('choose-folder', async (_e, suggested) => {
    if (process.env.KLIPSAMLER_OUTDIR) return path.join(process.env.KLIPSAMLER_OUTDIR, suggested);
    const base = app.getPath('videos');
    const res = await dialog.showOpenDialog(win, {
      title: 'Vælg hvor videoerne skal gemmes',
      defaultPath: base,
      buttonLabel: 'Gem her',
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    return path.join(res.filePaths[0], suggested);
  });

  ipcMain.handle('open-folder', (_e, dir) => shell.openPath(dir));

  // Filer uden sti (fx pakket ud af en ZIP i appen) skrives til en midlertidig fil i bidder.
  ipcMain.handle('temp-open', async (_e, name) => {
    tempDir ??= await fsp.mkdtemp(path.join(os.tmpdir(), 'klipsamler-filer-'));
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const file = path.join(tempDir, `${id}-${path.basename(name)}`);
    tempFiles.set(id, { file, handle: await fsp.open(file, 'w') });
    return id;
  });
  ipcMain.handle('temp-write', async (_e, id, chunk) => {
    await tempFiles.get(id).handle.write(Buffer.from(chunk));
  });
  ipcMain.handle('temp-close', async (_e, id) => {
    const t = tempFiles.get(id);
    await t.handle.close();
    return t.file;
  });

  ipcMain.handle('export-start', async (e, jobId, job) => {
    const controller = new AbortController();
    jobs.set(jobId, controller);
    try {
      return await engine.exportGroups(job, {
        signal: controller.signal,
        onProgress: (p) => {
          if (!e.sender.isDestroyed()) e.sender.send('export-progress', jobId, p);
        },
      });
    } catch (err) {
      if (err instanceof engine.CancelledError || controller.signal.aborted) throw new Error('CANCELLED');
      throw err;
    } finally {
      jobs.delete(jobId);
    }
  });
  ipcMain.handle('export-cancel', (_e, jobId) => jobs.get(jobId)?.abort());

  createWindow();
  setupUpdates(() => win);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  for (const c of jobs.values()) c.abort();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  app.quit();
});
