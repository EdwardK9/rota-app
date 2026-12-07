// Desktop wrapper for the Rota App.
//
// The app is an ordinary Express server (server.js) serving a web frontend out
// of public/. This file is the Electron main process: it boots that same
// server on a private loopback port and shows it in a normal app window, so a
// non-technical user can just double-click the installed app — no Docker, no
// terminal, no typing "localhost" into a browser.
//
// Their data (the SQLite database, payslip files, photos, backups) lives in the
// per-user application-data folder, e.g. %APPDATA%\Rota App\data on Windows, so
// it is private to that PC and survives app updates.

const { app, BrowserWindow, shell, dialog, Menu } = require('electron');
const path = require('path');

// A single running instance is plenty — and two instances sharing one SQLite
// file would fight. If a second launch happens, focus the existing window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// Point the server's data directory at the user's app-data folder BEFORE
// server.js (and db.js) are required, since db.js reads DATA_DIR at load time.
process.env.DATA_DIR = path.join(app.getPath('userData'), 'data');
// Let the OS hand us a free loopback port instead of fighting over 3000.
process.env.PORT = '0';

let mainWindow = null;

function startServer() {
  return new Promise((resolve, reject) => {
    let server;
    try {
      // server.js calls app.listen() on require and exports the http.Server.
      server = require(path.join(__dirname, '..', 'server.js'));
    } catch (err) {
      return reject(err);
    }
    const address = server.address && server.address();
    if (address) return resolve(address.port);
    server.once('listening', () => resolve(server.address().port));
    server.once('error', reject);
  });
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 880,
    minWidth: 360,
    title: 'Rota App',
    backgroundColor: '#ffffff',
    show: false,
    webPreferences: {
      // The renderer only ever talks to our own server over HTTP; it needs no
      // Node access, so keep the secure defaults on.
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Links meant to leave the app (e.g. the Rotageek login) open in the user's
  // real browser, where they are already signed in, rather than in this window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // A normal-looking click on an external link navigates the system browser too.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' && target.hostname !== 'localhost') {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  // A trimmed menu: keep the useful edit/clipboard and zoom items, drop the
  // developer and Electron-branding clutter a shipped app shouldn't show.
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]));

  let port;
  try {
    port = await startServer();
  } catch (err) {
    dialog.showErrorBox(
      'Rota App could not start',
      'The app failed to start its local server.\n\n' + String((err && err.stack) || err),
    );
    app.quit();
    return;
  }
  createWindow(port);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(port);
  });
});

// On Windows/Linux, closing the window exits the app.
app.on('window-all-closed', () => { app.quit(); });
