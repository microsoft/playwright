const { app, BrowserWindow } = require('electron');

app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 800,
    height: 600,
    show: !process.env.PWTEST_ELECTRON_HEADLESS,
    webPreferences: { sandbox: true, backgroundThrottling: !process.env.PWTEST_ELECTRON_HEADLESS },
  });
  win.loadURL('about:blank');
})

app.on('window-all-closed', e => e.preventDefault());
