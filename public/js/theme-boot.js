// Runs before the page is drawn (a classic, blocking script in <head>): picks
// the stylesheet and light/dark mode from the saved theme, so the page never
// flashes in the wrong theme. settings.js applies later changes.
// Keep THEMES and the default in step with settings.js.
(function () {
  var THEMES = ['modern-light', 'modern-dark', 'win2k-light', 'win2k-dark'];
  var theme = 'win2k-light';
  try {
    var v2 = localStorage.getItem('gitthing.settings.v2');
    var stored = JSON.parse(v2 !== null ? v2 : localStorage.getItem('gitthing.settings.v1') || '{}') || {};
    if (THEMES.indexOf(stored.theme) >= 0) theme = stored.theme;
    else if (stored.theme === 'dark') theme = 'win2k-dark';
  } catch (e) {
    // no storage: use the default
  }
  var parts = theme.split('-');
  var root = document.documentElement;
  root.setAttribute('data-look', parts[0]);
  root.setAttribute('data-theme', parts[1]);
  var link = document.getElementById('theme-css');
  if (link && link.getAttribute('href') !== '/css/' + parts[0] + '.css') link.setAttribute('href', '/css/' + parts[0] + '.css');
})();
