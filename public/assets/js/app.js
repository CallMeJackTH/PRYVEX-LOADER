(() => {
  'use strict';
  const statusEl = document.getElementById('status');
  const taglineEl = document.getElementById('tagline');
  const snippet = document.getElementById('snippet');
  snippet.textContent = 'local source = game:HttpGet("' + location.origin + '/raw/FILE_ID")\nloadstring(source)()';

  function setStatus(text, ok) {
    statusEl.textContent = text;
    statusEl.classList.toggle('is-ok', ok === true);
    statusEl.classList.toggle('is-off', ok === false);
  }

  fetch('/api/v1/public/status', { credentials: 'omit' })
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error('status ' + r.status))))
    .then((d) => {
      if (typeof d.tagline === 'string') taglineEl.textContent = d.tagline;
      if (d.maintenance) setStatus('Maintenance', false);
      else if (d.storage === false) setStatus('Degraded', false);
      else setStatus('Online', true);
    })
    .catch(() => setStatus('Unavailable', false));
})();
