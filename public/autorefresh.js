/* Reload the page when a new build lands, so nobody sits on a stale copy. */
(function () {
  var ENDPOINT = 'version.json';
  var INTERVAL = 30000;
  var current = null;
  var reloading = false;

  var paused = function () {
    // Never yank the page while an OAuth code is being exchanged.
    return /[?&]code=/.test(location.search);
  };

  var check = function () {
    if (paused()) return;

    fetch(ENDPOINT + '?t=' + Date.now(), { cache: 'no-store' })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (data) {
        if (!data || !data.build) return;

        if (current === null) {
          current = data.build;
          return;
        }

        if (data.build !== current) {
          reloading = true;
          location.reload();
        }
      })
      .catch(function () { /* offline — try again next tick */ });
  };

  fetch(ENDPOINT + '?t=' + Date.now(), { cache: 'no-store' })
    .then(function (response) { return response.ok ? response.json() : null; })
    .then(function (data) { if (data && data.build) current = data.build; })
    .catch(function () {})
    .then(function () {
      setInterval(function () {
        if (!reloading) check();
      }, INTERVAL);
    });

  window.addEventListener('focus', function () {
    if (!reloading) check();
  });
})();
