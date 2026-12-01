// ---------- Product page ----------
// Fills product.html from /api/products/<slug>: photos, name, price,
// description and the Add to Cart / Notify Me buttons (by current stock).
(async function ffProductPage() {
  const root = document.getElementById('pdpRoot');
  const slug = (location.pathname.match(/\/([a-z0-9-]+?)(?:\.html)?$/i) || [])[1];
  if (!root || !slug) return;

  await window.ffStorePromise; // so the store's name is known for the page title
  const brand = window.ffStoreName || 'YouSellUp';

  const notFound = () => {
    document.title = 'Product not found — ' + brand;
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
  const actions = p.inStock
    ? `<div class="pdp-buy-actions">
         <button class="btn add-to-cart-btn" data-product-id="${ffEscapeHtml(p.sku)}">Add to Cart</button>
         <button class="btn buy-now-btn" data-product-id="${ffEscapeHtml(p.sku)}">Buy Now</button>
       </div>
       <p class="pdp-buy-msg" id="pdpBuyMsg"></p>`
    : `<button class="btn notify-btn" data-product="${name}" data-sku="${ffEscapeHtml(p.sku)}">Notify Me</button>`;

  document.title = p.name + ' — ' + brand;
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
        <div class="pdp-price${p.inStock ? ' available' : ''}">${price}</div>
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
