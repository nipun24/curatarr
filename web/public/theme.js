// Runs before the page is drawn, so that it never flashes in the wrong colours. The choice in Settings wins over the device's.
(() => {
  const light = matchMedia('(prefers-color-scheme: light)');
  const apply = () => {
    let t; try { t = localStorage.getItem('curatarr.theme'); } catch { /* private window */ }
    t = t === 'light' || t === 'dark' ? t : light.matches ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    document.querySelector('meta[name=theme-color]').content = t === 'light' ? '#f5f2f8' : '#16121c'; // the phone's status bar
  };
  apply();
  light.addEventListener('change', apply);
  addEventListener('storage', apply); // another tab, or Settings
})();
