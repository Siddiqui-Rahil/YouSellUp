// ---------- Mobile side drawer ----------
// On phones the header links collapse into a hamburger button that opens a
// drawer from the right. The drawer is built from the real header links each
// time it opens (so the cart count and "Login" → account name are always
// current), and on /admin it also lists the admin tabs. Desktop is unchanged:
// the button and drawer are hidden by CSS above 768px.
(function () {
  const header = document.querySelector('header');
  const nav = header && header.querySelector('nav');
  if (!header || !nav) return;

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'nav-toggle';
  toggle.setAttribute('aria-label', 'Open menu');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'navDrawer');
  toggle.innerHTML = '<span></span><span></span><span></span>';
  header.appendChild(toggle);

  const overlay = document.createElement('div');
  overlay.className = 'nav-overlay';

  const drawer = document.createElement('aside');
  drawer.id = 'navDrawer';
  drawer.className = 'nav-drawer';
  drawer.setAttribute('role', 'dialog');
  drawer.setAttribute('aria-modal', 'true');
  drawer.setAttribute('aria-label', 'Menu');
  drawer.innerHTML = `
    <div class="drawer-head">
      <span class="drawer-title">${window.ffStoreName || 'YouSellUp'}</span>
      <button type="button" class="drawer-close" aria-label="Close menu">&times;</button>
    </div>
    <div class="drawer-links"></div>`;
  document.body.append(overlay, drawer);

  const links = drawer.querySelector('.drawer-links');
  const closeBtn = drawer.querySelector('.drawer-close');
  const mq = window.matchMedia('(max-width: 768px)');

  function fill() {
    links.innerHTML = '';
    // Admin: the tabs (Orders, Inventory …) are too wide for a phone, so they live here.
    const tabs = [...document.querySelectorAll('.admin-tab')];
    let lastGroup = '';
    tabs.forEach((tab) => {
      if (tab.dataset.group && tab.dataset.group !== lastGroup) {
        lastGroup = tab.dataset.group;
        const h = document.createElement('div');
        h.className = 'drawer-group';
        h.textContent = lastGroup;
        links.appendChild(h);
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'drawer-link' + (tab.classList.contains('active') ? ' active' : '');
      const badge = tab.querySelector('.admin-pill');
      b.textContent = (tab.dataset.label || tab.textContent.trim()) + (badge && !badge.hidden ? ` (${badge.textContent})` : '');
      b.addEventListener('click', () => { close(false); tab.click(); });
      links.appendChild(b);
    });
    if (tabs.length) {
      const hr = document.createElement('div');
      hr.className = 'drawer-divider';
      links.appendChild(hr);
    }
    [...nav.querySelectorAll('a')].filter((a) => getComputedStyle(a).display !== 'none').forEach((a) => {
      const href = a.getAttribute('href') || '#';
      const l = document.createElement('a');
      l.className = 'drawer-link';
      l.href = href;
      l.textContent = a.textContent.trim();
      if (!href.startsWith('#') && a.pathname === location.pathname) { l.classList.add('active'); l.setAttribute('aria-current', 'page'); }
      l.addEventListener('click', (e) => {
        if (href === '#') { e.preventDefault(); close(false); a.click(); } // e.g. Log out has its own handler
        else close(false);
      });
      links.appendChild(l);
    });
  }

  function open() {
    fill();
    document.body.classList.add('nav-open');
    toggle.setAttribute('aria-expanded', 'true');
    toggle.setAttribute('aria-label', 'Close menu');
    closeBtn.focus();
  }
  function close(refocus = true) {
    document.body.classList.remove('nav-open');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.setAttribute('aria-label', 'Open menu');
    if (refocus) toggle.focus();
  }

  toggle.addEventListener('click', () => (document.body.classList.contains('nav-open') ? close() : open()));
  closeBtn.addEventListener('click', () => close());
  overlay.addEventListener('click', () => close());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('nav-open')) close(); });
  mq.addEventListener('change', () => { if (!mq.matches) close(false); });
})();
