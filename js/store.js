// ---------- Which store is this? (loaded first on every page) ----------
// Asks /api/store which store this address belongs to, then:
//   * on the platform address, sends visitors to the platform page,
//   * on an unknown address, says so,
//   * on a store, puts the store's name wherever the pages say "YouSellUp"
//     (the built-in placeholder), and exposes it as window.ffStoreName.
// Pages that build text from JavaScript can `await window.ffStorePromise`.
(function () {
  const PLACEHOLDER = 'YouSellUp';
  const onPlatformPage = /^\/(platform|setup)(\.html)?$/.test(location.pathname);
  window.ffStoreName = '';

  // scroll effects (cosmetic; the pages work without them)
  const fx = document.createElement('script');
  fx.src = '/js/fx.js'; fx.defer = true;
  document.head.appendChild(fx);

  window.ffStorePromise = fetch('/api/store', { credentials: 'same-origin' })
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
      window.ffBrandColor = data.store.color || '#7d5fbf';
      brand(data.store);
      const apply = () => rebrand(data.store.name);
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
      return data;
    });

  // Accent colour (the theme's two purples) and logo, from the store's branding settings.
  function brand(store) {
    if (store.color) {
      const n = parseInt(store.color.slice(1), 16);
      const dark = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.round(v * 0.8)).map((v) => v.toString(16).padStart(2, '0')).join('');
      // alternate-section background: the accent, mostly dark (the theme is dark)
      const tint = [n >> 16, (n >> 8) & 255, n & 255].map((v, i) => Math.round(v * 0.14 + [10, 9, 17][i] * 0.86 + 6)).map((v) => v.toString(16).padStart(2, '0')).join('');
      const css = document.createElement('style');
      css.textContent = `:root{--rust:${store.color};--rust-dark:#${dark};--cream-dark:#${tint};}`;
      document.head.appendChild(css);
    }
    if (store.logo) {
      const css = document.createElement('style');
      css.textContent = '.logo .logo-img{height:36px;width:auto;max-width:200px;display:block;object-fit:contain}.logo a{display:block}';
      document.head.appendChild(css);
      const put = () => {
        const logo = document.querySelector('header .logo');
        if (!logo) return;
        const img = document.createElement('img');
        img.className = 'logo-img'; img.src = store.logo; img.alt = store.name;
        const target = logo.querySelector('a') || logo;
        const tag = target.querySelector('.admin-tag');
        target.textContent = '';
        target.appendChild(img);
        if (tag) target.appendChild(tag);
      };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', put); else put();
    }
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
})();
