// ---------- Scroll effects (loaded by js/store.js on every page) ----------
// * ambient blurred colour behind the page that drifts as you scroll,
// * a glass header that frosts over once you leave the top,
// * sections and cards that fade in out of a blur,
// * the home-page hero that blurs and lifts away as you scroll past it,
// * a soft highlight that follows the pointer over cards.
// Everything is cosmetic: with reduced-motion, or if this file fails, the page
// is complete and readable without it.
(function () {
  if (window.ffFx) return;
  window.ffFx = true;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.documentElement;
  const admin = () => document.body && document.body.classList.contains('admin-body');

  function start() {
    // ---- ambient orbs ----
    const orbs = document.createElement('div');
    orbs.className = 'fx-orbs';
    orbs.innerHTML = '<i></i><i></i><i></i>';
    document.body.prepend(orbs);
    const [o1, o2, o3] = orbs.children;

    // ---- scroll-linked values, one animation frame at a time ----
    const header = document.querySelector('header');
    const hero = document.querySelector('.hero');
    let ticking = false;
    function update() {
      ticking = false;
      const y = window.scrollY || 0;
      if (header) header.classList.toggle('scrolled', y > 24);
      if (reduce) return;
      o1.style.transform = `translate3d(${y * 0.04}px, ${y * 0.18}px, 0)`;
      o2.style.transform = `translate3d(${-y * 0.05}px, ${-y * 0.12}px, 0)`;
      o3.style.transform = `translate3d(${y * 0.03}px, ${-y * 0.22}px, 0)`;
      if (hero) {
        const h = hero.offsetHeight || 1;
        root.style.setProperty('--hero-p', Math.min(Math.max(y / (h * 0.8), 0), 1).toFixed(3));
        root.style.setProperty('--hero-y', (y * 0.25).toFixed(1));
      }
    }
    const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    update();

    if (reduce) return;
    root.classList.add('fx');

    // ---- reveal on scroll (not in the admin: it should feel instant there) ----
    const REVEAL = '.section-title,.section-sub,.category-bar,.story .circle-photo,.story .story-text,.product-card,' +
      '.contact h2,.contact-sub,.contact-link,.pdp-grid,.cart-row,.cart-summary,.checkout-address-box,' +
      '.auth-card,.order-confirm,.pf-step,.pf-hero h1,.pf-hero p,.pf-hero .btn,.pf-section h2';
    const io = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        const el = e.target;
        io.unobserve(el);
        requestAnimationFrame(() => el.classList.add('in'));
        // once shown, drop the effect so hover transforms etc. work normally
        setTimeout(() => { el.removeAttribute('data-reveal'); el.classList.remove('in'); el.style.removeProperty('--d'); }, 1300);
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' }) : null;

    function tag(scope) {
      if (!io || admin()) return;
      const fresh = [...scope.querySelectorAll(REVEAL)].filter((el) => !el.hasAttribute('data-reveal') && !el.dataset.fxDone);
      fresh.forEach((el, i) => {
        el.dataset.fxDone = '1';
        el.setAttribute('data-reveal', '');
        // stagger siblings that appear together (a grid of products)
        el.style.setProperty('--d', Math.min(i % 8, 7) * 70 + 'ms');
        io.observe(el);
      });
    }
    tag(document);
    // products, cart rows etc. are drawn by scripts after the page loads
    let pending = false;
    new MutationObserver(() => {
      if (pending) return;
      pending = true;
      requestAnimationFrame(() => { pending = false; tag(document); });
    }).observe(document.body, { childList: true, subtree: true });
  }

  // ---- pointer highlight on glass cards ----
  const GLOW = '.product-card,.auth-card,.pf-step,.admin-card,.checkout-address-box';
  document.addEventListener('pointermove', (e) => {
    const card = e.target.closest && e.target.closest(GLOW);
    if (!card) return;
    if (!card.hasAttribute('data-glow')) card.setAttribute('data-glow', '');
    const r = card.getBoundingClientRect();
    card.style.setProperty('--mx', (e.clientX - r.left) + 'px');
    card.style.setProperty('--my', (e.clientY - r.top) + 'px');
  }, { passive: true });

  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
