/**
 * Automatisk opdatering fra GitHub-udgivelsen "klipsamler-desktop".
 * Den installerede udgave henter en ny version i baggrunden og installerer den, når appen lukkes
 * (eller med det samme via "Genstart nu"). Den bærbare udgave kan ikke opdatere sig selv; den får
 * kun besked med et link.
 */
const { app, ipcMain, shell } = require('electron');

const FEED = 'https://github.com/itsJulike/opskrifter/releases/download/klipsamler-desktop/';
const PAGE = 'https://github.com/itsJulike/opskrifter/releases/tag/klipsamler-desktop';
const SIX_HOURS = 6 * 60 * 60 * 1000;

function setupUpdates(getWindow) {
  let state = { status: 'idle', current: app.getVersion() };
  const send = (patch) => {
    state = { ...state, ...patch };
    const w = getWindow();
    if (w && !w.isDestroyed()) w.webContents.send('update-state', state);
  };
  ipcMain.handle('update-state', () => state);
  ipcMain.handle('update-open-page', () => shell.openExternal(PAGE));

  const portable = !!process.env.PORTABLE_EXECUTABLE_FILE;
  if (!app.isPackaged || process.env.KLIPSAMLER_TEST || process.platform !== 'win32') {
    ipcMain.handle('update-install', () => {});
    return;
  }

  const { autoUpdater } = require('electron-updater');
  autoUpdater.setFeedURL({ provider: 'generic', url: FEED });
  autoUpdater.autoDownload = !portable;
  autoUpdater.autoInstallOnAppQuit = !portable;
  // Filnavnene er de samme fra version til version, så den hentes altid helt.
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.logger = null;

  autoUpdater.on('update-available', (info) => send({ status: portable ? 'available-portable' : 'downloading', version: info.version }));
  autoUpdater.on('download-progress', (p) => send({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => send({ status: 'ready', version: info.version }));
  autoUpdater.on('error', () => {
    // Ingen net eller GitHub svarer ikke: prøv igen senere uden at forstyrre.
    if (state.status === 'downloading') send({ status: 'idle' });
  });

  ipcMain.handle('update-install', () => {
    if (state.status === 'ready') autoUpdater.quitAndInstall(false, true);
  });

  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 5000);
  setInterval(() => {
    if (state.status === 'idle') check();
  }, SIX_HOURS);
}

module.exports = { setupUpdates };
