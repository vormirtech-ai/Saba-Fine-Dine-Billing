/**
 * Not a module on purpose: it has to run even when the modules fail to load.
 * A loading screen that never ends is the worst error message there is.
 */
(function () {
  function say(message) {
    var place = document.getElementById('boot-message');
    if (place && !window.sabaStarted) place.textContent = message;
  }
  if (location.protocol === 'file:') {
    document.addEventListener('DOMContentLoaded', function () {
      say('Saba cannot run by opening this file. Start it with the Saba shortcut on the Desktop (run "npm run windows" once to make it), then open the address it shows.');
    });
    return;
  }
  setTimeout(function () {
    if (window.sabaStarted) return;
    var files = ['src/main.js', 'src/mode.js', 'src/core/app.js', 'src/net/client.js', 'src/shared/till.js', 'src/views/order.js', 'styles/app.css'];
    Promise.all(files.map(function (file) {
      return fetch(file, { cache: 'no-store' }).then(
        function (response) { return response.ok ? '' : file + ' (' + response.status + ')'; },
        function () { return file + ' (could not be reached)'; }
      );
    })).then(function (missing) {
      missing = missing.filter(Boolean);
      say(missing.length ? 'Some files did not load: ' + missing.join(', ') : 'Still starting…');
    });
  }, 6000);
  setTimeout(function () {
    say('Saba did not start. Close other Saba tabs and reload this page. If it happens again, check the browser console for details.');
  }, 25000);
})();
