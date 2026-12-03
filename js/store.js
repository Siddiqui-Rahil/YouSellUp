// ---------- Which store is this? (loaded first on every page) ----------
// Asks /api/store which store this address belongs to, then:
//   * on the platform address, sends visitors to the platform page,
//   * on an unknown address, says so,
//   * on a store, puts the store's name wherever the pages say "YouSellUp"
//     (the built-in placeholder), applies the store's theme and branding, and
//     exposes the name as window.ffStoreName.
// Pages that build text from JavaScript can `await window.ffStorePromise`.
//
// Themes (api/_lib/themes.js, css/style.css "THEMES"): a theme only sets <html> attributes and
// CSS variables, so every page picks it up without knowing about it. The admin never gets one.
// The owner's live preview (admin → Themes) is this same storefront in an iframe named
// "ys-preview": it asks for the draft theme and takes live changes by postMessage.
(function () {
  const PLACEHOLDER = 'YouSellUp';
  const onPlatformPage = /^\/(platform|setup)(\.html)?$/.test(location.pathname);
  const onAdminPage = /^\/admin(\.html)?$/.test(location.pathname);
  const previewing = window.name === 'ys-preview'; // the owner's preview frame
  const CACHE_KEY = 'ys_theme:' + location.host;
  window.ffStoreName = '';
  let lastStore = null;
  let gotLive = false; // the preview frame has received a live edit from the admin

  // scroll effects (cosmetic; the pages work without them)
  const fx = document.createElement('script');
  fx.src = '/js/fx.js'; fx.defer = true;
  document.head.appendChild(fx);

  window.ffStorePromise = fetch('/api/store' + (previewing ? '?preview=1' : ''), { credentials: 'same-origin' })
    .then((res) => (res.ok ? res.json() : res.status === 404 ? { missing: true } : null))
    .catch(() => null)
    .then((data) => {
      if (!data) return null; // backend unreachable (e.g. a static file preview): leave the page as it is
      if (data.platform) {
        if (!onPlatformPage) location.replace('/platform.html');
        return data;
      }
      if (data.missing) {
        document.addEventListener('DOMContentLoaded', () => {
          document.title = 'Store not found';
          document.body.innerHTML = '<main style="font-family:Poppins,sans-serif;text-align:center;padding:30vh 6% 0"><h1 style="font-family:Georgia,serif">Store not found</h1><p style="margin-top:12px;color:#8a8074">There is no store at this address, or it is not available right now.</p></main>';
        });
        return data;
      }
      if (onPlatformPage) { if (!data.preview) location.replace('/'); return data; }
      window.ffStoreName = data.store.name;
      lastStore = data.store;
      if (onAdminPage) {
        accent(data.store.color, 'dark'); window.ffBrandColor = data.store.color || '#7d5fbf';
        // a way back to the platform (all your stores) from a store's admin
        const link = () => { const a = document.getElementById('adminPlatform'); if (a && data.platformUrl) { a.href = data.platformUrl; a.hidden = false; } };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', link); else link();
      }
      else {
        if (!gotLive) applyTheme(data.theme, data.store);
        if (!previewing) { try { localStorage.setItem(CACHE_KEY, JSON.stringify({ slug: data.store.slug, color: data.store.color, theme: data.theme })); } catch (e) { /* storage full or blocked */ } }
      }
      logo(data.store);
      const apply = () => rebrand(data.store.name);
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
      return data;
    });

  // Live changes from the admin's customizer (same origin only).
  if (previewing) {
    window.addEventListener('message', (e) => {
      if (e.origin !== location.origin || !e.data || e.data.type !== 'ys-theme' || !e.data.theme) return;
      gotLive = true;
      applyTheme(e.data.theme, lastStore || {});
    });
  }

  // ---------- theme ----------
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  const hex = (r, g, b) => [r, g, b].map((v) => clamp(v).toString(16).padStart(2, '0')).join('');
  const rgb = (c) => { const n = parseInt(c.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const SAFE_FONT = /^[A-Za-z][A-Za-z ]{0,29}$/;
  const SAFE_HEX = /^#[0-9a-fA-F]{6}$/;

  // The accent colour and the shades derived from it (darker for hover, lighter for text on dark pages,
  // and a tint for the alternate section background). `mode` says whether the page is light or dark.
  function accent(color, mode) {
    const h = document.documentElement;
    const names = ['--rust', '--rust-dark', '--cream-dark', '--accent-text'];
    if (!color || !SAFE_HEX.test(color)) { names.forEach((n) => h.style.removeProperty(n)); return; }
    const [r, g, b] = rgb(color);
    h.style.setProperty('--rust', color);
    h.style.setProperty('--rust-dark', '#' + hex(r * 0.8, g * 0.8, b * 0.8));
    if (mode === 'light') {
      h.style.setProperty('--cream-dark', '#' + hex(r * 0.07 + 250 * 0.93, g * 0.07 + 248 * 0.93, b * 0.07 + 245 * 0.93));
      h.style.removeProperty('--accent-text'); // the light palette uses the darker shade
    } else {
      h.style.setProperty('--cream-dark', '#' + hex(r * 0.14 + 10 * 0.86 + 6, g * 0.14 + 9 * 0.86 + 6, b * 0.14 + 17 * 0.86 + 6));
      h.style.setProperty('--accent-text', '#' + hex(r + (255 - r) * 0.55, g + (255 - g) * 0.55, b + (255 - b) * 0.55));
    }
  }

  function setAttr(name, value) {
    const h = document.documentElement;
    if (value === undefined || value === null || value === '') h.removeAttribute(name); else h.setAttribute(name, value);
  }

  // theme = { id, mode, settings, defaults, fonts:[stylesheet urls] }, store = { color } (the store's own accent, if any)
  function applyTheme(theme, store) {
    if (!theme || !theme.id) return;
    const h = document.documentElement;
    const s = theme.settings || {}, d = theme.defaults || {};
    h.setAttribute('data-theme', theme.id);
    h.setAttribute('data-mode', theme.mode === 'light' ? 'light' : 'dark');
    setAttr('data-card', s.card || d.card);
    setAttr('data-grid', s.grid || d.grid);
    setAttr('data-hero', s.hero || d.hero);
    setAttr('data-story', s.show_story === false ? 'off' : '');
    setAttr('data-contact', s.show_contact === false ? 'off' : '');
    const radius = s.radius || d.radius;
    if (radius !== undefined && /^\d{1,2}$/.test(String(radius))) h.style.setProperty('--radius', radius + 'px'); else h.style.removeProperty('--radius');

    // fonts: load the stylesheets the theme (or the merchant's choice) needs, then point the variables at them
    (theme.fonts || []).forEach((url) => {
      if (!/^https:\/\/fonts\.googleapis\.com\/css2\?/.test(url) || document.querySelector(`link[data-ys-font="${url}"]`)) return;
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = url; l.setAttribute('data-ys-font', url);
      document.head.appendChild(l);
    });
    const heading = s.heading_font || d.heading_font, body = s.body_font || d.body_font;
    if (heading && SAFE_FONT.test(heading)) h.style.setProperty('--font-heading', `'${heading}', serif`); else h.style.removeProperty('--font-heading');
    if (body && SAFE_FONT.test(body)) h.style.setProperty('--font-body', `'${body}', sans-serif`); else h.style.removeProperty('--font-body');

    // accent: the merchant's theme choice, else the store's brand colour, else the theme's own
    const chosen = s.accent || (store && store.color) || null;
    accent(chosen, h.getAttribute('data-mode'));
    window.ffBrandColor = chosen || d.accent || '#7d5fbf';

    announce(s.announcement);
  }

  function announce(text) {
    const make = () => {
      let bar = document.querySelector('.ys-announce');
      if (!text) { if (bar) bar.remove(); document.body.classList.remove('has-announce'); return; }
      if (!bar) { bar = document.createElement('div'); bar.className = 'ys-announce'; bar.setAttribute('role', 'status'); document.body.prepend(bar); }
      bar.textContent = text; // text only, never markup
      document.body.classList.add('has-announce');
    };
    if (document.body) make(); else document.addEventListener('DOMContentLoaded', make);
  }

  // ---------- logo ----------
  function logo(store) {
    if (!store.logo) return;
    const css = document.createElement('style');
    css.textContent = '.logo .logo-img{height:36px;width:auto;max-width:200px;display:block;object-fit:contain}.logo a{display:block}';
    document.head.appendChild(css);
    const put = () => {
      const el = document.querySelector('header .logo');
      if (!el) return;
      const img = document.createElement('img');
      img.className = 'logo-img'; img.src = store.logo; img.alt = store.name;
      const target = el.querySelector('a') || el;
      const tag = target.querySelector('.admin-tag');
      target.textContent = '';
      target.appendChild(img);
      if (tag) target.appendChild(tag);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', put); else put();
  }

  // Repeat visitors: apply the theme they saw last time straight away, so a light theme doesn't
  // flash dark while /api/store loads. It is replaced as soon as the real answer arrives.
  // (Runs last in this file, once the helpers above exist.)
  function applyCached() {
    if (onPlatformPage || onAdminPage || previewing) return;
    try {
      const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
      if (c && c.theme) applyTheme(c.theme, { color: c.color || null });
    } catch (e) { /* no cache */ }
  }

  function rebrand(name) {
    if (document.title.includes(PLACEHOLDER)) document.title = document.title.split(PLACEHOLDER).join(name);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeValue.includes(PLACEHOLDER) && !/^(SCRIPT|STYLE|TEXTAREA|NOSCRIPT)$/.test(n.parentNode.nodeName)
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach((n) => { n.nodeValue = n.nodeValue.split(PLACEHOLDER).join(name); });
    document.querySelectorAll('[alt],[title],[aria-label],[placeholder]').forEach((el) => {
      ['alt', 'title', 'aria-label', 'placeholder'].forEach((a) => {
        const v = el.getAttribute(a);
        if (v && v.includes(PLACEHOLDER)) el.setAttribute(a, v.split(PLACEHOLDER).join(name));
      });
    });
  }

  applyCached();
})();
