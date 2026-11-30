(() => {
  'use strict';
  const MAX_BYTES = 512 * 1024;
  let csrf = '';

  const $ = (selector) => document.querySelector(selector);
  function el(tag, props, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (value !== false && value != null) node.setAttribute(key, value === true ? '' : value);
    }
    for (const child of children.flat()) if (child != null) node.append(child);
    return node;
  }

  async function api(method, path, body) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const response = await fetch('/api/v1/' + path, {
      method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await response.json(); } catch { /* non-JSON error body */ }
    if (!response.ok) {
      const error = new Error((data && data.error && data.error.message) || 'Request failed (' + response.status + ')');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  let toastTimer = 0;
  function toast(message, bad) {
    const node = $('#toast');
    node.textContent = message;
    node.classList.toggle('bad', !!bad);
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 3200);
  }

  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast(label + ' copied');
    } catch {
      const area = el('textarea', { 'aria-hidden': 'true' });
      area.value = text;
      document.body.append(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      toast(ok ? label + ' copied' : 'Copy failed', !ok);
    }
  }

  const fmtSize = (n) => (n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB');
  const fmtDate = (iso) => new Date(iso).toLocaleString();
  const pill = (enabled) => el('span', { class: 'pill ' + (enabled ? 'on' : 'off'), text: enabled ? 'Enabled' : 'Disabled' });

  /* ---------- login ---------- */
  function loginPage() {
    $('#login-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      $('#login-error').textContent = '';
      try {
        await api('POST', 'auth/login', { password: $('#password').value });
        location.replace('/admin');
      } catch (err) {
        $('#login-error').textContent = err.message;
      }
    });
  }

  /* ---------- dashboard ---------- */
  async function dashboardPage() {
    const { files, stats } = await api('GET', 'files');
    const items = [['Total files', stats.total], ['Enabled', stats.enabled], ['Disabled', stats.disabled], ['Storage used', fmtSize(stats.totalBytes)]];
    $('#stats').replaceChildren(...items.map(([label, value]) => el('div', { class: 'card' }, el('strong', { text: String(value) }), el('span', { text: label }))));
    const rows = files.slice(0, 5).map((f) => el('tr', {},
      el('td', { text: f.name }), el('td', { class: 'mono', text: f.id }), el('td', {}, pill(f.enabled)), el('td', { text: fmtDate(f.updatedAt) })));
    $('#recent').replaceChildren(...(rows.length ? rows : [el('tr', {}, el('td', { colspan: 4, class: 'empty', text: 'No files yet. Create one in Files.' }))]));
  }

  /* ---------- files ---------- */
  function filesPage() {
    const dialog = $('#editor');
    let current = null; // file view being edited, null when creating
    let originalSource = '';
    let uploadName = '';
    let searchTimer = 0;

    async function refresh() {
      const params = new URLSearchParams();
      if ($('#q').value.trim()) params.set('q', $('#q').value.trim());
      if ($('#filter').value) params.set('status', $('#filter').value);
      try {
        const { files } = await api('GET', 'files?' + params);
        renderList(files);
      } catch (err) { toast(err.message, true); }
    }

    function renderList(files) {
      if (!files.length) {
        $('#list').replaceChildren(el('tr', {}, el('td', { colspan: 5, class: 'empty', text: 'No files match. Use "New file" to add a Lua script.' })));
        return;
      }
      $('#list').replaceChildren(...files.map((f) => el('tr', {},
        el('td', { text: f.name }),
        el('td', { class: 'mono', text: f.id }),
        el('td', { text: fmtSize(f.size) }),
        el('td', {}, pill(f.enabled)),
        el('td', { class: 'actions' },
          el('button', { class: 'small', type: 'button', text: 'Edit', onclick: () => openEditor(f.id) }),
          el('button', { class: 'small', type: 'button', text: f.enabled ? 'Disable' : 'Enable', onclick: () => toggle(f) }),
          el('button', { class: 'small', type: 'button', text: 'Raw URL', onclick: () => copy(f.urls.raw, 'Raw URL') }),
          el('button', { class: 'small', type: 'button', text: 'Landing', onclick: () => copy(f.urls.landing, 'Landing URL') }),
          el('button', { class: 'small', type: 'button', text: 'Loader', onclick: () => copy(f.loader, 'Loader code') })))));
    }

    async function toggle(file) {
      try {
        await api('PUT', 'files/' + encodeURIComponent(file.id), { enabled: !file.enabled, expectedVersion: file.version });
        toast(file.enabled ? 'Disabled' : 'Enabled');
      } catch (err) { toast(err.message, true); }
      refresh();
    }

    function resetEditor() {
      $('#editor-error').textContent = '';
      $('#f-upload').value = '';
      uploadName = '';
    }

    function openNew() {
      current = null; originalSource = ''; resetEditor();
      $('#editor-title').textContent = 'New file';
      $('#f-name').value = ''; $('#f-slug').value = ''; $('#f-source').value = ''; $('#f-enabled').checked = true;
      $('#slug-row').hidden = false; $('#links').hidden = true; $('#delete').hidden = true;
      dialog.showModal();
    }

    async function openEditor(id) {
      try {
        const { file, source } = await api('GET', 'files/' + encodeURIComponent(id));
        current = file; originalSource = source; resetEditor();
        $('#editor-title').textContent = 'Edit ' + file.id;
        $('#f-name').value = file.name; $('#f-source').value = source; $('#f-enabled').checked = file.enabled;
        $('#slug-row').hidden = true; $('#links').hidden = false; $('#delete').hidden = false;
        $('#c-raw').onclick = () => copy(file.urls.raw, 'Raw URL');
        $('#c-landing').onclick = () => copy(file.urls.landing, 'Landing URL');
        $('#c-loader').onclick = () => copy(file.loader, 'Loader code');
        dialog.showModal();
      } catch (err) { toast(err.message, true); }
    }

    $('#f-upload').addEventListener('change', async (event) => {
      const file = event.target.files[0];
      if (!file) return;
      if (file.size > MAX_BYTES) { $('#editor-error').textContent = 'File is larger than 512 KB.'; event.target.value = ''; return; }
      if (!/\.(lua|txt)$/i.test(file.name)) { $('#editor-error').textContent = 'Only .lua and .txt files are accepted.'; event.target.value = ''; return; }
      $('#f-source').value = await file.text();
      uploadName = file.name;
      $('#editor-error').textContent = '';
      if (!$('#f-name').value) $('#f-name').value = file.name.replace(/\.(lua|txt)$/i, '');
    });

    $('#editor-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      $('#editor-error').textContent = '';
      const source = $('#f-source').value;
      try {
        if (current) {
          const body = { name: $('#f-name').value, enabled: $('#f-enabled').checked, expectedVersion: current.version };
          if (source !== originalSource) { body.source = source; if (uploadName) body.filename = uploadName; }
          await api('PUT', 'files/' + encodeURIComponent(current.id), body);
        } else {
          const body = { name: $('#f-name').value, source, enabled: $('#f-enabled').checked };
          if ($('#f-slug').value.trim()) body.slug = $('#f-slug').value.trim();
          if (uploadName) body.filename = uploadName;
          await api('POST', 'files', body);
        }
        dialog.close();
        toast('Saved');
        refresh();
      } catch (err) {
        $('#editor-error').textContent = err.message;
        if (err.status === 409) refresh();
      }
    });

    $('#cancel').addEventListener('click', () => dialog.close());
    $('#delete').addEventListener('click', async () => {
      if (!current || !confirm('Delete ' + current.id + '? This cannot be undone.')) return;
      try {
        await api('DELETE', 'files/' + encodeURIComponent(current.id) + '?v=' + current.version);
        dialog.close();
        toast('Deleted');
        refresh();
      } catch (err) { $('#editor-error').textContent = err.message; }
    });
    $('#new-file').addEventListener('click', openNew);
    $('#q').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(refresh, 250); });
    $('#filter').addEventListener('change', refresh);
    return refresh();
  }

  /* ---------- settings ---------- */
  async function settingsPage() {
    const { settings, system } = await api('GET', 'settings');
    $('#s-tagline').value = settings.tagline;
    $('#s-prank-image').value = settings.prankImageUrl || '';
    $('#s-maint').checked = !!settings.maintenance;
    const rows = [['Site URL', system.siteUrl], ['Blob storage', system.storage === 'ok' ? 'Connected' : 'Error']];
    for (const [name, ok] of Object.entries(system.configured)) rows.push([name, ok ? 'Set' : 'Missing']);
    $('#system').replaceChildren(...rows.map(([k, v]) => el('li', {}, el('span', { text: k }), el('span', { class: 'mono', text: v }))));
    $('#settings-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await api('PUT', 'settings', {
          tagline: $('#s-tagline').value,
          maintenance: $('#s-maint').checked,
          prankImageUrl: $('#s-prank-image').value.trim(),
        });
        toast('Settings saved');
      } catch (err) { toast(err.message, true); }
    });
  }

  /* ---------- boot ---------- */
  async function boot() {
    const page = document.body.dataset.page;
    const session = await api('GET', 'auth/session');
    if (page === 'login') {
      if (session.authenticated) { location.replace('/admin'); return; }
      loginPage();
      return;
    }
    if (!session.authenticated) { location.replace('/admin/login'); return; }
    csrf = session.csrf;
    $('#logout').addEventListener('click', async () => {
      try { await api('POST', 'auth/logout', {}); } catch { /* cookie may already be gone */ }
      location.replace('/admin/login');
    });
    if (page === 'dashboard') await dashboardPage();
    else if (page === 'files') await filesPage();
    else if (page === 'settings') await settingsPage();
  }

  boot().catch((err) => {
    if (document.body.dataset.page === 'login') $('#login-error').textContent = err.message;
    else toast(err.message, true);
  });
})();
