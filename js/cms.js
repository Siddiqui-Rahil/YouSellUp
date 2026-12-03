// Applies text and images edited in /admin → Site content on top of the
// built-in defaults in the page. If the request fails the page just keeps its defaults.
// In the admin's preview frame: show text as it is typed, before it is saved (admin → Homepage content).
if (window.name === 'ys-preview') {
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || e.data.type !== 'ys-content' || !e.data.texts) return;
    Object.entries(e.data.texts).forEach(([key, v]) => {
      if (typeof v !== 'string' || !v) return;
      document.querySelectorAll('[data-cms]').forEach((el) => { if (el.dataset.cms === key) el.textContent = v; });
    });
  });
}

window.ffCmsPromise = (async function ffCms() { // (js/store.js waits for this before it reveals the page)
  let data;
  try {
    const res = await fetch('/api/site-content', { credentials: 'same-origin' });
    if (!res.ok) return;
    data = await res.json();
  } catch (e) { return; }
  const t = data.texts || {}, img = data.images || {};
  document.querySelectorAll('[data-cms]').forEach((el) => { const v = t[el.dataset.cms]; if (v) el.textContent = v; });
  document.querySelectorAll('[data-cms-img]').forEach((el) => { const v = img[el.dataset.cmsImg]; if (v) el.src = v; });
  document.querySelectorAll('[data-cms-bg]').forEach((el) => {
    const v = img[el.dataset.cmsBg];
    if (v) el.style.background = `center / cover no-repeat url("${v}")`;
  });
  document.querySelectorAll('[data-cms-mailto]').forEach((el) => { const v = t[el.dataset.cmsMailto]; if (v) el.href = 'mailto:' + v; });
  const handle = (t.contact_instagram || '').replace(/^@/, '').replace(/[^A-Za-z0-9._]/g, '');
  if (handle) {
    document.querySelectorAll('[data-cms-instagram]').forEach((el) => { el.href = 'https://instagram.com/' + handle; });
    document.querySelectorAll('[data-cms-handle]').forEach((el) => { el.textContent = '@' + handle; });
  } else {
    // No Instagram set for this store: don't show someone else's placeholder.
    document.querySelectorAll('[data-cms-instagram]').forEach((el) => { el.style.display = 'none'; });
  }
  if (!t.contact_email) document.querySelectorAll('[data-cms-mailto]').forEach((el) => { el.style.display = 'none'; });
})();
