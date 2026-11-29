'use strict';

const { ipcRenderer } = require('electron');

if (process.platform === 'win32') {
  window.addEventListener('DOMContentLoaded', () => {
    const root = document.documentElement;
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    let lastTheme;
    const syncTheme = () => {
      const theme = root.dataset.theme || (systemTheme.matches ? 'dark' : 'light');
      if (theme === lastTheme) return;
      lastTheme = theme;
      ipcRenderer.send('desktop:titlebar-theme', theme);
    };
    new MutationObserver(syncTheme).observe(root, { attributeFilter: ['data-theme'] });
    systemTheme.addEventListener('change', syncTheme);
    syncTheme();
  }, { once: true });
}
