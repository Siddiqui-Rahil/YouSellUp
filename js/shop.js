// ---------- Shop grid (home page) ----------
// Draws the product cards from /api/catalog, so prices, stock and new
// products added in /admin show up without editing this page.
(async function ffShop() {
  const grid = document.getElementById('plpGrid');
  if (!grid) return;

  let products, categories;
  try {
    const res = await fetch('/api/catalog');
    if (!res.ok) throw new Error('catalog');
    ({ products, categories } = await res.json());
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

  function drawBar() {
    if (!bar) return;
    if (categories.length < 1) { bar.innerHTML = ''; return; }
    const chip = (slug, label, count) => `
      <a class="category-chip${slug === active ? ' active' : ''}" href="${slug ? '/?category=' + encodeURIComponent(slug) : '/'}#collection" data-category="${ffEscapeHtml(slug)}"${slug === active ? ' aria-current="true"' : ''}>
        ${ffEscapeHtml(label)} <span class="category-count">${count}</span>
      </a>`;
    bar.innerHTML = chip('', 'All', products.length) + categories.map((c) => chip(c.slug, c.name, c.count)).join('');
  }

  if (bar) {
    bar.addEventListener('click', (e) => {
      const link = e.target.closest('.category-chip');
      if (!link) return;
      e.preventDefault();
      active = link.dataset.category;
      history.replaceState(null, '', (active ? '/?category=' + encodeURIComponent(active) : '/') + '#collection');
      drawBar();
      drawGrid();
    });
  }

  function drawGrid() {
    const shown = active ? products.filter((p) => p.categories.some((c) => c.slug === active)) : products;
    if (!shown.length) {
      grid.innerHTML = '<p class="cart-empty">No products in this category yet.</p>';
      return;
    }
    grid.innerHTML = shown.map(card).join('');
  }

  function card(p) {
    const name = ffEscapeHtml(p.name);
    const href = '/products/' + encodeURIComponent(p.slug) + '.html';
    const img = p.image ? `<img src="${ffEscapeHtml(encodeURI(p.image))}" alt="${name}">` : '';
    const badge = p.inStock
      ? '<span class="in-stock-badge">In Stock</span>'
      : '<span class="sold-out-badge">Sold Out</span>';
    // In stock: buy straight from the grid (js/main.js handles the clicks). The photo
    // and name still open the product page.
    const variants = p.variants || [];
    const action = variants.length && p.inStock
      ? `<div class="card-actions"><a class="btn" href="${href}">Choose Options</a></div>`
      : p.inStock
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
          ${variants.length ? `<div class="variant-chips" aria-label="${variants.length} options">${variants.map((v) =>
            `<span class="variant-chip${v.inStock ? '' : ' sold-out'}">${ffEscapeHtml(v.label)}</span>`).join('')}</div>` : ''}
          <div class="product-price${p.inStock ? ' available' : ''}">${p.priceFrom ? '<span class="price-from">From</span> ' : ''}${rupees(p.price)}</div>
        </div>
      </a>
      <div class="product-info">${action}</div>
    </div>`;
  }

  drawBar();
  drawGrid();
})();
