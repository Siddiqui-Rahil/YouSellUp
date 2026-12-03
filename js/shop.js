// ---------- Shop grid (home page) ----------
// Draws the product cards from /api/catalog, so prices, stock and new
// products added in /admin show up without editing this page.
(async function ffShop() {
  const grid = document.getElementById('plpGrid');
  if (!grid) return;

  let products, categories;
  // The last catalog is kept for this tab, so going back or opening the shop again paints at once;
  // the fresh copy is fetched right behind it and replaces it only if something changed.
  const CACHE_KEY = 'ys.catalog.' + location.host;
  const fetchCatalog = async () => {
    const res = await fetch('/api/catalog');
    if (!res.ok) throw new Error('catalog');
    const text = await res.text();
    try { sessionStorage.setItem(CACHE_KEY, text); } catch (e) { /* storage full or blocked: fine */ }
    return text;
  };
  let first = null, freshText = null;
  try { first = sessionStorage.getItem(CACHE_KEY); } catch (e) { /* ignore */ }
  try {
    if (!first) first = freshText = await fetchCatalog();
    ({ products, categories } = JSON.parse(first));
  } catch (err) {
    grid.innerHTML = '<p class="cart-empty">We couldn’t load the collection right now. Please refresh in a moment.</p>';
    return;
  }
  if (!products.length) {
    grid.innerHTML = '<p class="cart-empty">New pieces are coming soon.</p>';
    return;
  }

  const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

  // The chosen category lives in the address (/?category=skincare), so a filtered shop can be shared or bookmarked.
  const bar = document.getElementById('categoryBar');
  let active = new URLSearchParams(location.search).get('category') || '';
  if (!categories.some((c) => c.slug === active)) active = ''; // unknown or hidden category → show everything

  // The category block, in the format the store chose (data-catfmt on <html>): buttons, picture tiles,
  // round pictures or a dropdown. It sits wherever the store placed it (js/store.js moves the block).
  const fmtNow = () => document.documentElement.getAttribute('data-catfmt') || 'chips';
  const href = (slug) => (slug ? '/?category=' + encodeURIComponent(slug) : '/') + '#collection';
  const pic = (c) => { const p = products.find((x) => x.image && x.categories.some((k) => k.slug === c.slug)); return p ? `<img src="${ffEscapeHtml(encodeURI(p.image))}" alt="" loading="lazy" decoding="async">` : ''; };
  function drawBar() {
    if (!bar) return;
    const fmt = fmtNow();
    bar.className = 'category-bar cat-fmt-' + fmt;
    if (categories.length < 1) { bar.innerHTML = ''; return; }
    const on = (slug) => (slug === active ? ' active' : '');
    const cur = (slug) => (slug === active ? ' aria-current="true"' : '');
    if (fmt === 'tiles') {
      bar.innerHTML = categories.map((c) => `<a class="cat-tile${on(c.slug)}" href="${href(c.slug)}" data-category="${ffEscapeHtml(c.slug)}"${cur(c.slug)}>${pic(c)}
        <span class="cat-tile-name">${ffEscapeHtml(c.name)}<small>${c.count} ${c.count === 1 ? 'item' : 'items'}</small></span></a>`).join('');
    } else if (fmt === 'circles') {
      const one = (slug, name, img) => `<a class="cat-circle${on(slug)}" href="${href(slug)}" data-category="${ffEscapeHtml(slug)}"${cur(slug)}><span class="cat-circle-img">${img}</span><span class="cat-circle-name">${ffEscapeHtml(name)}</span></a>`;
      bar.innerHTML = one('', 'All', products[0] && products[0].image ? `<img src="${ffEscapeHtml(encodeURI(products[0].image))}" alt="" loading="lazy">` : '') + categories.map((c) => one(c.slug, c.name, pic(c))).join('');
    } else if (fmt === 'dropdown') {
      bar.innerHTML = `<label class="cat-select"><span>Shop by category</span><select aria-label="Category">
        <option value=""${active ? '' : ' selected'}>All products (${products.length})</option>
        ${categories.map((c) => `<option value="${ffEscapeHtml(c.slug)}"${c.slug === active ? ' selected' : ''}>${ffEscapeHtml(c.name)} (${c.count})</option>`).join('')}</select></label>`;
    } else {
      const chip = (slug, label, count) => `
      <a class="category-chip${on(slug)}" href="${href(slug)}" data-category="${ffEscapeHtml(slug)}"${cur(slug)}>
        ${ffEscapeHtml(label)} <span class="category-count">${count}</span>
      </a>`;
      bar.innerHTML = chip('', 'All', products.length) + categories.map((c) => chip(c.slug, c.name, c.count)).join('');
    }
  }
  // the store changed how categories look or where they go (admin preview) → draw them again
  document.addEventListener('ys-layout', () => { drawBar(); });

  function choose(slug, scroll) {
    active = slug;
    history.replaceState(null, '', (active ? '/?category=' + encodeURIComponent(active) : '/') + '#collection');
    drawBar();
    drawGrid();
    if (scroll) document.getElementById('collection').scrollIntoView({ behavior: 'smooth' });
  }
  if (bar) {
    bar.addEventListener('click', (e) => {
      const link = e.target.closest('[data-category]');
      if (!link) return;
      e.preventDefault();
      // a picture tile pressed twice goes back to everything; blocks outside the shop scroll down to the products
      choose(link.classList.contains('cat-tile') && link.dataset.category === active ? '' : link.dataset.category, !bar.closest('#collection'));
    });
    bar.addEventListener('change', (e) => { if (e.target.matches('select')) choose(e.target.value, !bar.closest('#collection')); });
  }

  function drawGrid() {
    const shown = active ? products.filter((p) => p.categories.some((c) => c.slug === active)) : products;
    if (!shown.length) {
      grid.innerHTML = '<p class="cart-empty">No products in this category yet.</p>';
      return;
    }
    grid.innerHTML = shown.map(card).join('');
  }

  // Products sharing a Group are variants of each other (sizes, shades …).
  const siblingsOf = (p) => (p.group ? products.filter((x) => x.group === p.group) : []);
  const tagOf = (p) => p.size || p.colour || p.name;

  // "Also available in": one chip per variant, linking to that variant's own page.
  function chips(p) {
    const sibs = siblingsOf(p);
    if (sibs.length < 2) return '';
    return `<div class="variant-chips" aria-label="${sibs.length} variants">${sibs.map((x) => x.sku === p.sku
      ? `<span class="variant-chip current">${ffEscapeHtml(tagOf(x))}</span>`
      : `<a class="variant-chip${x.inStock ? '' : ' sold-out'}" href="/products/${encodeURIComponent(x.slug)}.html">${ffEscapeHtml(tagOf(x))}</a>`).join('')}</div>`;
  }

  function card(p) {
    const name = ffEscapeHtml(p.name);
    const href = '/products/' + encodeURIComponent(p.slug) + '.html';
    const img = p.image ? `<img src="${ffEscapeHtml(encodeURI(p.image))}" alt="${name}" loading="lazy" decoding="async">` : '';
    const badge = p.inStock
      ? '<span class="in-stock-badge">In Stock</span>'
      : '<span class="sold-out-badge">Sold Out</span>';
    // In stock: buy straight from the grid (js/main.js handles the clicks). The photo
    // and name still open the product page.
    const action = p.inStock
      ? `<div class="card-actions">
           <button class="btn add-to-cart-btn" data-product-id="${ffEscapeHtml(p.sku)}">Add to Cart</button>
           <button class="btn buy-now-btn" data-product-id="${ffEscapeHtml(p.sku)}">Buy Now</button>
         </div>`
      : `<button class="btn notify-btn" data-product="${name}" data-sku="${ffEscapeHtml(p.sku)}">Notify Me</button>`;
    return `
    <div class="product-card${p.inStock ? '' : ' sold-out'}" data-product-id="${ffEscapeHtml(p.sku)}" data-slug="${ffEscapeHtml(p.slug)}">
      <a href="${href}" class="product-link">
        <div class="product-img">${badge}${img}</div>
        <div class="product-info">
          <h3>${name}</h3>
          ${p.size ? `<span class="size-tag">${ffEscapeHtml(p.size)}</span>` : ''}
          <div class="product-price${p.inStock ? ' available' : ''}">${rupees(p.price)}</div>
        </div>
      </a>
      <div class="product-info">${chips(p)}${action}</div>
    </div>`;
  }

  drawBar();
  drawGrid();

  // behind a cached first paint: fetch the fresh catalog and redraw if it is different
  if (freshText === null) {
    try {
      const text = await fetchCatalog();
      if (text !== first) {
        ({ products, categories } = JSON.parse(text));
        if (!categories.some((c) => c.slug === active)) active = '';
        drawBar(); drawGrid();
      }
    } catch (e) { /* keep what is on screen */ }
  }
})();
