// ---------- Product page ----------
// Fills product.html from /api/products/<slug>: photos, name, price,
// description and the Add to Cart / Notify Me buttons (by current stock).
(async function ffProductPage() {
  const root = document.getElementById('pdpRoot');
  const slug = (location.pathname.match(/\/([a-z0-9-]+?)(?:\.html)?$/i) || [])[1];
  if (!root || !slug) return;

  const notFound = () => {
    document.title = 'Product not found — Fresh Fusion';
    root.innerHTML = `
      <div class="cart-empty">
        <p>We couldn’t find that product.</p>
        <a href="/index.html#collection" class="btn">Shop the Collection</a>
      </div>`;
  };

  let p;
  try {
    const res = await fetch('/api/products/' + encodeURIComponent(slug));
    if (!res.ok) return notFound();
    p = (await res.json()).product;
  } catch (err) {
    root.innerHTML = '<p class="cart-empty">We couldn’t load this product right now. Please refresh in a moment.</p>';
    return;
  }

  const name = ffEscapeHtml(p.name);
  const src = (u) => ffEscapeHtml(encodeURI(u));
  const price = '₹' + Number(p.price).toLocaleString('en-IN', { minimumFractionDigits: p.price % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const images = p.images || [];

  const badge = p.inStock
    ? '<span class="in-stock-badge">In Stock</span>'
    : '<span class="sold-out-badge">Sold Out</span>';
  const main = images.length ? `<img id="pdpMainImage" src="${src(images[0])}" alt="${name}" title="Click to view all photos">` : '';
  const thumbs = images.length > 1
    ? '<div class="pdp-thumbs">' + images.map((u, i) => `
        <button class="pdp-thumb${i === 0 ? ' active' : ''}" data-full="${src(u)}">
          <img src="${src(u)}" alt="${name} — photo ${i + 1}">
        </button>`).join('') + '</div>'
    : '';
  // What to buy: the product itself, or (when it has options) the chosen variant.
  const variants = p.variants || [];
  const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const buyHtml = (sku, label, inStock) => inStock
    ? `<div class="pdp-buy-actions">
         <button class="btn add-to-cart-btn" data-product-id="${ffEscapeHtml(sku)}">Add to Cart</button>
         <button class="btn buy-now-btn" data-product-id="${ffEscapeHtml(sku)}">Buy Now</button>
       </div>
       <p class="pdp-buy-msg" id="pdpBuyMsg"></p>`
    : `<button class="btn notify-btn" data-product="${ffEscapeHtml(label)}" data-sku="${ffEscapeHtml(sku)}">Notify Me</button>`;
  // Opens on the first option that's in stock.
  let chosen = variants.find((v) => v.inStock) || variants[0] || null;
  const variantPicker = variants.length
    ? `<div class="pdp-variants"><h2>Choose an option: <span id="pdpVariantName"></span></h2>
         <div class="variant-options" role="radiogroup" aria-label="Options">${variants.map((v) => `
           <button type="button" class="variant-option${v.inStock ? '' : ' sold-out'}" role="radio" data-sku="${ffEscapeHtml(v.sku)}">
             ${ffEscapeHtml(v.label)}${v.inStock ? '' : ' <small>Sold out</small>'}</button>`).join('')}</div></div>`
    : '';
  const actions = `<div id="pdpBuy">${variantPicker}<div id="pdpBuyActions">${variants.length ? '' : buyHtml(p.sku, p.name, p.inStock)}</div></div>`;

  document.title = p.name + ' — Fresh Fusion';
  root.innerHTML = `
    <span class="breadcrumb"><a href="/index.html#collection">Shop</a> / ${name}</span>
    <div class="pdp-grid">
      <div class="pdp-gallery">
        <div class="pdp-image">${badge}${main}</div>
        ${thumbs}
      </div>
      <div class="pdp-info">
        <h1>${name}</h1>
        ${p.size ? `<span class="size-tag">${ffEscapeHtml(p.size)}</span>` : ''}
        <div class="pdp-price${p.inStock ? ' available' : ''}" id="pdpPrice">${p.priceFrom ? '<span class="price-from">From</span> ' : ''}${price}</div>
        ${(p.categories || []).length ? `<p class="pdp-cats">${p.categories.map((c) =>
          `<a href="/?category=${encodeURIComponent(c.slug)}#collection">${ffEscapeHtml(c.name)}</a>`).join('')}</p>` : ''}
        <p class="pdp-desc">${ffEscapeHtml(p.description)}</p>
        ${actions}
      </div>
    </div>
    <div class="pdp-nav">
      <a class="prev" href="/index.html#collection">
        <span class="pdp-nav-label">Back to</span>
        Shop Our Collection
      </a>
    </div>`;

  // Picking an option updates the price and the buy buttons (or Notify Me if it's sold out).
  function chooseVariant(v) {
    chosen = v;
    document.querySelectorAll('.variant-option').forEach((b) => {
      const on = b.dataset.sku === v.sku;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    document.getElementById('pdpVariantName').textContent = v.label;
    const priceEl = document.getElementById('pdpPrice');
    priceEl.classList.toggle('available', v.inStock);
    priceEl.textContent = rupees(v.price == null ? p.price : v.price);
    document.getElementById('pdpBuyActions').innerHTML = buyHtml(v.sku, p.name + ' — ' + v.label, v.inStock);
  }
  if (variants.length) {
    chooseVariant(chosen);
    document.querySelector('.variant-options').addEventListener('click', (e) => {
      const b = e.target.closest('.variant-option');
      const v = b && variants.find((x) => x.sku === b.dataset.sku);
      if (v) chooseVariant(v);
    });
  }

  if (typeof ffProductGroup === 'function') ffProductGroup(); // "More Lip Tints" etc.

  // Click the main photo to see every photo in full (uncropped), one under the
  // other in a scrolling view. Opens at the photo that was showing.
  const mainImg = document.getElementById('pdpMainImage');
  if (mainImg) {
    mainImg.addEventListener('click', () => {
      const start = Math.max(0, [...document.querySelectorAll('.pdp-thumb')].findIndex((t) => t.classList.contains('active')));
      const opener = document.activeElement;
      const viewer = document.createElement('div');
      viewer.className = 'pdp-viewer';
      viewer.setAttribute('role', 'dialog');
      viewer.setAttribute('aria-modal', 'true');
      viewer.setAttribute('aria-label', name + ' photos');
      viewer.innerHTML = `
        <button type="button" class="pdp-viewer-close" aria-label="Close">&times;</button>
        <div class="pdp-viewer-scroll">
          ${images.map((u, i) => `<img src="${src(u)}" alt="${name} — photo ${i + 1} of ${images.length}">`).join('')}
        </div>`;
      document.body.appendChild(viewer);
      document.body.style.overflow = 'hidden';

      const close = () => {
        viewer.remove();
        document.body.style.overflow = '';
        document.removeEventListener('keydown', onKey);
        if (opener && opener.focus) opener.focus();
      };
      const onKey = (e) => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', onKey);
      viewer.addEventListener('click', (e) => {
        if (e.target.tagName !== 'IMG') close(); // the backdrop or the × — not the photo itself
      });
      viewer.querySelector('.pdp-viewer-close').focus();
      const scroller = viewer.querySelector('.pdp-viewer-scroll');
      const target = scroller.children[start];
      // Photos load at their own heights, so wait for the first ones before jumping to the right place.
      Promise.all([...scroller.children].slice(0, start + 1).map((im) => (im.complete ? 1 : new Promise((r) => { im.onload = im.onerror = r; }))))
        .then(() => { if (target && start > 0) scroller.scrollTop = target.offsetTop - 16; });
    });
  }
})();
