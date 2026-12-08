// Shows the page in the theme of the last user before the application is loaded, so that a dark page does not flash light.
// The same rule as ThemeService, which takes over once the application runs: a separate file, as the content security policy
// forbids the scripts written in the page.
(function () {
  try {
    var theme = window.localStorage.getItem('oibus-theme');
    var dark = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-bs-theme', dark ? 'dark' : 'light');
  } catch (error) {
    // no storage (e.g. blocked by the browser): the page stays light until the application applies the theme
  }
})();
