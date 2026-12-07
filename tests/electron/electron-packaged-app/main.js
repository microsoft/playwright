const { app, BrowserWindow } = require('electron');

app.setPath('appData', process.env.PWTEST_ELECTRON_USER_DATA_DIR);

app.on('window-all-closed', e => e.preventDefault());

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 800, height: 600, show: !process.env.PWTEST_ELECTRON_HEADLESS, webPreferences: { backgroundThrottling: !process.env.PWTEST_ELECTRON_HEADLESS } });
  win.loadURL('data:text/html,<h1>Packaged app</h1>');
});
