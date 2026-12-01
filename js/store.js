// ---------- Which store is this? (loaded first on every page) ----------
// Asks /api/store which store this address belongs to, then:
//   * on the platform address, sends visitors to the platform page,
//   * on an unknown address, says so,
//   * on a store, puts the store's name wherever the pages say "YouSellUp"
//     (the built-in placeholder), and exposes it as window.ffStoreName.
// Pages that build text from JavaScript can `await window.ffStorePromise`.
(function () {
  const PLACEHOLDER = 'YouSellUp';
  const onPlatformPage = /^\/platform(\.html)?$/.test(location.pathname);
  window.ffStoreName = '';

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
      if (onPlatformPage) { location.replace('/'); return data; }
      window.ffStoreName = data.store.name;
      const apply = () => rebrand(data.store.name);
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
      return data;
    });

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
