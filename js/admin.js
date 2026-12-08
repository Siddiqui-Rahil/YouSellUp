// ---------- Store admin portal (/admin) ----------
// Inventory (add / reduce / set), products (add, edit, hide) and photos.
// Everything here is checked again on the server — this page only talks to
// /api/admin/*, which requires an admin account and a CSRF token.
(function () {
  const root = document.getElementById('adminRoot');
  const esc = ffEscapeHtml;
  const rupees = (n) => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const $ = (sel, el) => (el || document).querySelector(sel);

  // Scrolling the mouse wheel over a focused number box would silently change its value
  // (a price or a stock count). Drop focus instead, so the page just scrolls.
  document.addEventListener('wheel', () => {
    const el = document.activeElement;
    if (el && el.tagName === 'INPUT' && el.type === 'number') el.blur();
  }, { passive: true });

  let products = [];
  let categories = []; // [{ id, name, slug, active, products }]
  let tab = 'home';

  // ---------- helpers ----------
  // Loader: a spinner over the page while any request is running (saves, uploads, deletes,
  // reloads), so the screen never looks blank or frozen. It also blocks double-clicks.
  // Appears after a short delay so quick requests don't flicker.
  let busyCount = 0;
  let busyTimer;
  function setBusy(delta) {
    busyCount += delta;
    let el = document.getElementById('adminLoader');
    if (busyCount > 0) {
      if (!el) {
        el = document.createElement('div');
        el.id = 'adminLoader';
        el.className = 'admin-loader';
        el.setAttribute('role', 'status');
        el.innerHTML = `
          <svg class="admin-cart" viewBox="0 0 80 64" aria-hidden="true">
            <rect class="ci ci1" x="27" y="14" width="9" height="9" rx="2"/>
            <rect class="ci ci2" x="38" y="14" width="9" height="9" rx="2"/>
            <rect class="ci ci3" x="49" y="14" width="9" height="9" rx="2"/>
            <path class="cb" d="M4 6h10l8 34h36l7-24H18" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
            <g class="cw"><circle cx="28" cy="52" r="5" fill="none" stroke="currentColor" stroke-width="3"/><line x1="28" y1="48" x2="28" y2="56" stroke="currentColor" stroke-width="2"/></g>
            <g class="cw"><circle cx="52" cy="52" r="5" fill="none" stroke="currentColor" stroke-width="3"/><line x1="52" y1="48" x2="52" y2="56" stroke="currentColor" stroke-width="2"/></g>
          </svg>
          <span>Please wait\u2026</span>`;
        document.body.appendChild(el);
      }
      clearTimeout(busyTimer);
      busyTimer = setTimeout(() => { if (busyCount > 0) el.classList.add('show'); }, 150);
    } else {
      busyCount = 0;
      clearTimeout(busyTimer);
      if (el) el.classList.remove('show');
    }
  }

  async function api(method, url, body) {
    const quiet = url.includes('/slug-preview'); // typing preview; no loader
    if (!quiet) setBusy(1);
    try {
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': window.ffCsrfToken || '' },
        credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      return data;
    } finally {
      if (!quiet) setBusy(-1);
    }
  }

  let toastTimer;
  function toast(msg, isError) {
    const el = document.getElementById('adminToast');
    el.textContent = msg;
    el.className = 'admin-toast show' + (isError ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'admin-toast'; }, isError ? 6000 : 2800);
  }
  const fail = (err) => toast(err.message || String(err), true);

  // ---------- photos: crop, then upload at full quality ----------
  // Photos are NOT shrunk. "Use original" sends the file's own bytes untouched;
  // a crop keeps the cropped area's full native resolution and is saved in the
  // photo's own format (PNG stays lossless; JPEG/WebP at 98%). Only if the
  // result is over the upload limit is quality lowered, step by step (never
  // below 80%), then size, and the admin is told. 3.1 MB is the most that fits in one upload to the server
  // (Vercel caps a request at 4.5 MB, and photos travel as base64).
  const MAX_PHOTO_BYTES = 3.1 * 1024 * 1024;
  const PHOTO_TYPE_RE = /^image\/(jpeg|png|webp)$/;
  const mb = (n) => (n / 1024 / 1024).toFixed(1) + ' MB';

  const toBlob = (canvas, type, quality) => new Promise((r) => canvas.toBlob(r, type, quality));

  // Encodes a canvas as close to lossless as the size limit allows.
  // → { blob, reduced } where `reduced` says quality or size had to come down.
  async function encodeWithinLimit(canvas, type) {
    const tries = type === 'image/png' ? [['image/png']] : [[type, 0.98], [type, 0.94], [type, 0.9], [type, 0.85], [type, 0.8]];
    for (let i = 0; i < tries.length; i++) {
      const blob = await toBlob(canvas, ...tries[i]);
      if (blob && blob.type === tries[i][0] && blob.size <= MAX_PHOTO_BYTES) return { blob, reduced: i > 0 };
    }
    // Still too big (e.g. a large PNG): fall back to high-quality JPEG, then scale down gently.
    let c = canvas;
    for (let scale = 1; scale > 0.3; scale *= 0.85) {
      const flat = document.createElement('canvas'); // white behind transparency, which JPEG can't hold
      flat.width = Math.round(canvas.width * scale);
      flat.height = Math.round(canvas.height * scale);
      const ctx = flat.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, flat.width, flat.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(c, 0, 0, flat.width, flat.height);
      const blob = await toBlob(flat, 'image/jpeg', 0.92);
      if (blob && blob.size <= MAX_PHOTO_BYTES) return { blob, reduced: true };
    }
    throw new Error('That photo is too large to upload.');
  }

  // Shows the crop window for one photo.
  // → { blob, reduced } to upload, null to skip it; rejects with 'cancelled' to stop the whole batch.
  function cropPhoto(file, index, total, { recrop = false } = {}) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const overlay = document.createElement('div');
      overlay.className = 'crop-overlay';
      overlay.innerHTML = `
        <div class="crop-dialog" role="dialog" aria-modal="true" aria-label="Crop photo">
          <h2>${recrop ? 'Crop photo' : `Crop photo ${index} of ${total}`} <span class="admin-muted">${esc(file.name)}</span></h2>
          <div class="crop-stage"><img id="cropImg" alt=""></div>
          <div class="crop-tools">
            <span class="admin-muted">Shape:</span>
            <button type="button" class="btn-small" data-ratio="1">Square (as in shop)</button>
            <button type="button" class="btn-small btn-ghost" data-ratio="0.8">4:5</button>
            <button type="button" class="btn-small btn-ghost" data-ratio="0.75">3:4</button>
            <button type="button" class="btn-small btn-ghost" data-ratio="NaN">Free</button>
            <span class="admin-muted" style="margin-left:10px;">Rotate:</span>
            <button type="button" class="btn-small btn-ghost" data-rotate="-90" aria-label="Rotate left">↶</button>
            <button type="button" class="btn-small btn-ghost" data-rotate="90" aria-label="Rotate right">↷</button>
          </div>
          <p class="admin-muted" id="cropInfo">&nbsp;</p>
          <div class="crop-actions">
            <button type="button" class="btn-small" data-act="crop">${recrop ? 'Save crop' : 'Crop &amp; add'}</button>
            ${recrop ? '' : `<button type="button" class="btn-small btn-ghost" data-act="original">Use original (no crop)</button>
            <button type="button" class="btn-small btn-ghost" data-act="skip">Skip this photo</button>`}
            <button type="button" class="btn-small btn-danger" data-act="cancel">${recrop ? 'Cancel' : 'Cancel all'}</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);

      const img = overlay.querySelector('#cropImg');
      const info = overlay.querySelector('#cropInfo');
      let cropper;
      const close = () => { cropper && cropper.destroy(); URL.revokeObjectURL(url); overlay.remove(); document.removeEventListener('keydown', onKey); };
      const onKey = (e) => { if (e.key === 'Escape') { close(); reject(new Error('cancelled')); } };
      document.addEventListener('keydown', onKey);

      const showSize = () => {
        const d = cropper.getData(true);
        info.textContent = `Crop: ${d.width} × ${d.height} px (saved at full resolution)`;
      };
      img.addEventListener('load', () => {
        cropper = new Cropper(img, {
          viewMode: 1, aspectRatio: 1, autoCropArea: 1, background: false, responsive: true, checkOrientation: true,
          crop: showSize
        });
      });
      img.src = url;

      overlay.addEventListener('click', async (e) => {
        const ratioBtn = e.target.closest('[data-ratio]');
        if (ratioBtn && cropper) {
          cropper.setAspectRatio(parseFloat(ratioBtn.dataset.ratio));
          overlay.querySelectorAll('[data-ratio]').forEach((b) => b.classList.toggle('btn-ghost', b !== ratioBtn));
          return;
        }
        const rotBtn = e.target.closest('[data-rotate]');
        if (rotBtn && cropper) { cropper.rotate(parseInt(rotBtn.dataset.rotate, 10)); return; }

        const act = e.target.closest('[data-act]');
        if (!act) return;
        if (act.dataset.act === 'cancel') { close(); return reject(new Error('cancelled')); }
        if (act.dataset.act === 'skip') { close(); return resolve(null); }
        act.disabled = true;
        try {
          if (act.dataset.act === 'original' && file.size <= MAX_PHOTO_BYTES) {
            close();
            return resolve({ blob: file, reduced: false }); // the file exactly as uploaded
          }
          let canvas;
          if (act.dataset.act === 'original') { // too big to send as-is: re-encode, uncropped
            canvas = document.createElement('canvas');
            const bmp = await createImageBitmap(file);
            canvas.width = bmp.width; canvas.height = bmp.height;
            canvas.getContext('2d').drawImage(bmp, 0, 0);
          } else {
            canvas = cropper.getCroppedCanvas({ imageSmoothingQuality: 'high' });
          }
          const result = await encodeWithinLimit(canvas, file.type);
          close();
          resolve(result);
        } catch (err) {
          act.disabled = false;
          fail(err);
        }
      });
    });
  }

  // Walks through the chosen files, letting the admin crop each.
  // → [{ blob, reduced }]; rejects with 'cancelled' if they cancel.
  async function preparePhotos(files) {
    const wrong = files.find((f) => !PHOTO_TYPE_RE.test(f.type));
    if (wrong) throw new Error(`"${wrong.name}" isn't a JPG, PNG or WebP photo.`);
    const out = [];
    for (let i = 0; i < files.length; i++) {
      const r = await cropPhoto(files[i], i + 1, files.length);
      if (r) out.push(r);
    }
    return out;
  }

  const blobToBase64 = (blob) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1]);
    fr.onerror = reject;
    fr.readAsDataURL(blob);
  });

  async function uploadPrepared(productId, prepared) {
    let done = 0;
    for (const { blob } of prepared) {
      toast(`Uploading photo ${done + 1} of ${prepared.length}…`);
      await api('POST', `/api/admin/products/${productId}/images`, { data: await blobToBase64(blob) });
      done++;
    }
    const lowered = prepared.filter((p) => p.reduced).length;
    if (lowered) toast(`${lowered} photo${lowered === 1 ? ' was' : 's were'} over ${mb(MAX_PHOTO_BYTES)}, so saved at slightly lower quality.`, true);
    return done;
  }

  async function uploadPhotos(productId, files) {
    return uploadPrepared(productId, await preparePhotos(files));
  }

  async function loadProducts() {
    const [pr, ca] = await Promise.all([api('GET', '/api/admin/products'), api('GET', '/api/admin/categories')]);
    products = pr.products;
    categories = ca.categories;
  }

  // ---------- screens ----------
  function showMessage(html) {
    root.innerHTML = `<div class="admin-card admin-narrow">${html}</div>`;
  }

  function showLogin() {
    showMessage(`
      <h1>Admin login</h1>
      <p class="admin-muted">Log in with your admin account.</p>
      <p class="auth-error" id="adminLoginError"></p>
      <form id="adminLoginForm">
        <div class="auth-field"><label for="aEmail">Email</label><input type="email" id="aEmail" autocomplete="email" required></div>
        <div class="auth-field"><label for="aPassword">Password</label><input type="password" id="aPassword" autocomplete="current-password" required></div>
        <button type="submit" class="btn">Log in</button>
      </form>`);
    $('#adminLoginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#adminLoginError');
      err.classList.remove('show');
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ email: $('#aEmail').value.trim(), password: $('#aPassword').value })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not log in.');
        location.reload();
      } catch (ex) {
        err.textContent = ex.message;
        err.classList.add('show');
      }
    });
  }

  // ---------- navigation ----------
  // A sidebar grouped by what the owner is trying to do, in plain words (the drawer on phones lists the same buttons).
  // The keys (data-tab) are what the code uses; the names are what people read.
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`;
  const ICONS = {
    home: 'M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z',
    orders: 'M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0',
    products: 'M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82zM7 7h.01',
    inventory: 'M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5',
    prices: 'M6 3h12M6 8h12M6 13l8.5 8M6 13h3c6.667 0 6.667-10 0-10',
    categories: 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
    order: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    design: 'M3 3h18v6H3zM3 13h8v8H3zM15 13h6M15 17h6M15 21h6',
    themes: 'M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z',
    site: 'M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4z',
    settings: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
    delivery: 'M1 3h15v13H1zM16 8h4l3 3v5h-7zM5.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM18.5 21a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    activity: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2',
    guide: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01'
  };
  const NAV = [
    { group: 'Overview', items: [['home', 'Home']] },
    { group: 'Selling', items: [['orders', 'Orders'], ['products', 'Products'], ['inventory', 'Stock'], ['prices', 'Prices'], ['categories', 'Categories'], ['order', 'Arrange products']] },
    { group: 'Design', items: [['design', 'Store Design'], ['themes', 'Themes'], ['site', 'Homepage content']] },
    { group: 'Store', items: [['settings', 'Store settings'], ['delivery', 'Delivery charges']] },
    { group: 'More', items: [['activity', 'History'], ['guide', 'Help & guides']] }
  ];
  // The title and one sentence of explanation at the top of every screen.
  const PAGES = {
    home: ['Home', 'How your store is doing, and what to do next.'],
    orders: ['Orders', 'Paid orders waiting to be packed and shipped. Mark an order shipped and the customer is emailed.'],
    products: ['Products', 'Add products, change their details and photos, hide them or delete them.'],
    inventory: ['Stock', 'How many of each product you have. Customers see “sold out” at zero.'],
    prices: ['Prices', 'Change prices one at a time, or many at once.'],
    categories: ['Categories', 'The filter buttons above your products, for example “Skincare” or “Gifts”.'],
    order: ['Arrange products', 'Drag your products into the order customers will see them in.'],
    design: ['Store Design', 'How your homepage is put together: the banner, how categories look and where they go, and where “About us” sits.'],
    themes: ['Themes', 'Choose how your store looks. Your products, prices and checkout stay exactly the same.'],
    site: ['Homepage content', 'The words and pictures on your homepage. Open a card, change what you like and press its Save button.'],
    settings: ['Store settings', 'Your store’s name and address, how you get paid, delivery and emails.'],
    delivery: ['Delivery charges', 'What customers pay for delivery. Enter 0 for free delivery.'],
    activity: ['History', 'Every stock and price change, with who made it and when.'],
    guide: ['Help & guides', 'Short step-by-step guides for running your store.']
  };

  function renderShell() {
    root.innerHTML = `
      <div class="admin-layout">
        <aside class="admin-side" aria-label="Admin menu">
          <nav>
            ${NAV.map((g) => `
              <div class="admin-nav-group">
                <span class="admin-nav-title">${esc(g.group)}</span>
                ${g.items.map(([key, label]) => `
                  <button type="button" class="admin-tab" data-tab="${key}" data-group="${esc(g.group)}" data-label="${esc(label)}">
                    ${svg(ICONS[key])}<span class="admin-tab-label">${esc(label)}</span>${key === 'orders' ? '<b class="admin-pill" id="orderBadge" hidden></b>' : ''}
                  </button>`).join('')}
              </div>`).join('')}
          </nav>
        </aside>
        <section class="admin-main">
          <div class="admin-pagehead" id="adminHead"></div>
          <div id="adminPanel"></div>
        </section>
      </div>`;
    root.querySelectorAll('.admin-tab').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; renderTab({ top: true }); }));
    renderTab();
    refreshOrderBadge();
  }

  // The number of orders waiting to be shipped, on the Orders button (and in the phone menu).
  async function refreshOrderBadge() {
    try {
      const ov = await api('GET', '/api/admin/overview');
      const n = ov.orders.toShip;
      const el = $('#orderBadge');
      if (el) { el.textContent = n; el.hidden = !n; }
    } catch (e) { /* the badge is a nicety */ }
  }

  function renderTab(opts = {}) {
    if (!PAGES[tab]) tab = 'home';
    root.querySelectorAll('.admin-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    const [title, text] = PAGES[tab];
    $('#adminHead').innerHTML = `<h1>${esc(tab === 'home' ? 'Welcome back' : title)}</h1><p>${esc(text)}</p>`;
    try { history.replaceState(null, '', '#' + tab); } catch (e) { /* not important */ }
    if (opts.top) window.scrollTo(0, 0);
    ({ home: renderHome, orders: renderOrders, inventory: renderInventory, prices: renderPrices, products: renderProducts, categories: renderCategories, order: renderOrder, delivery: renderDelivery, settings: renderSettings, themes: renderThemes, design: renderDesign, site: renderSite, activity: renderActivity, guide: renderGuide })[tab]();
  }

  const thumb = (p) => p.image
    ? `<img class="admin-thumb" src="${esc(encodeURI(p.image))}" alt="">`
    : '<span class="admin-thumb admin-thumb-empty"></span>';

  // Products that share a Group are variants of each other (only when at least two exist).
  const isVariant = (p) => !!p.group && products.filter((x) => x.group === p.group).length > 1;
  // Small "Variant · 200 ml" badge shown next to a variant's name in every admin list.
  const variantBadge = (p) => isVariant(p)
    ? ` <span class="admin-vbadge">Variant${p.size ? ' \u00B7 ' + esc(p.size) : ''}</span>` : '';

  // ---------- guide ----------
  // How-to for the store owner (text lives in js/admin-guide.js). The first section starts open.
  function renderGuide() {
    const sections = window.ffAdminGuide || [];
    $('#adminPanel').innerHTML = `
      <div class="admin-card admin-guide">
        <h2>How to use the admin</h2>
        <p class="admin-muted">Step-by-step help for everyday tasks. Click a heading to open it.</p>
        ${sections.map((g, i) => `<details class="admin-guide-item"${i === 0 ? ' open' : ''}><summary>${esc(g.title)}</summary><div class="admin-guide-body">${g.html}</div></details>`).join('')}
      </div>`;
  }

  // ---------- inventory ----------
  function inventoryRow(p) {
    return `
      <tr data-sku="${esc(p.sku)}">
        <td class="admin-prod">${thumb(p)}<div><strong>${esc(p.name)}</strong>${variantBadge(p)}
          <div class="admin-muted">${esc(p.sku)}${p.active ? '' : ' · <span class="admin-flag">hidden</span>'}</div></div></td>
        <td class="num" data-cell="quantity">${p.quantity}</td>
        <td class="num" data-cell="reserved">${p.reserved}</td>
        <td class="num" data-cell="available"><strong>${Math.max(p.quantity - p.reserved, 0)}</strong></td>
        <td class="admin-actions">
          <input type="number" min="1" step="1" value="1" class="admin-qty" aria-label="Units">
          <button class="btn-small" data-act="add">Add</button>
          <button class="btn-small btn-ghost" data-act="reduce">Reduce</button>
          <button class="btn-small btn-ghost" data-act="set" title="Set the shelf count to exactly this number">Set to</button>
        </td>
      </tr>`;
  }

  function renderInventory() {
    const withSku = products.filter((p) => p.sku);
    $('#adminPanel').innerHTML = `
      <div class="admin-card">
        <div class="admin-toolbar">
          <input type="search" id="invSearch" placeholder="Search products…" class="admin-search">
          <input type="text" id="invNote" maxlength="200" placeholder="Note for the next change (optional)" class="admin-note">
        </div>
        <p class="admin-muted">On shelf = what you physically have. Reserved = held for payments in progress. Available = what customers can buy.</p>
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Product</th><th class="num">On shelf</th><th class="num">Reserved</th><th class="num">Available</th><th>Change stock</th></tr></thead>
            <tbody id="invBody">${withSku.map(inventoryRow).join('')}</tbody>
          </table>
        </div>
      </div>`;

    $('#invSearch').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      document.querySelectorAll('#invBody tr').forEach((tr) => {
        tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    });

    $('#invBody').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const tr = btn.closest('tr');
      const n = parseInt($('.admin-qty', tr).value, 10);
      if (!Number.isInteger(n) || n < (btn.dataset.act === 'set' ? 0 : 1)) return toast('Enter a whole number of units.', true);
      const body = { sku: tr.dataset.sku, note: $('#invNote').value.trim() || undefined };
      if (btn.dataset.act === 'set') body.set = n;
      else body.delta = btn.dataset.act === 'add' ? n : -n;

      tr.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        const r = await api('POST', '/api/admin/inventory', body);
        $('[data-cell=quantity]', tr).textContent = r.quantity;
        $('[data-cell=reserved]', tr).textContent = r.reserved;
        $('[data-cell=available]', tr).innerHTML = `<strong>${r.available}</strong>`;
        const p = products.find((x) => x.sku === r.sku);
        if (p) { p.quantity = r.quantity; p.reserved = r.reserved; }
        toast(`${tr.querySelector('strong').textContent}: ${r.quantity} on shelf.`);
      } catch (err) { fail(err); }
      tr.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    });
  }

  // ---------- prices ----------
  function renderPrices() {
    const list = products.filter((p) => p.price != null);
    $('#adminPanel').innerHTML = `
      <div class="admin-card">
        <h2>Prices</h2>
        <p class="admin-muted">Edit a price (or use the bulk tool), then press <strong>Save</strong>. Shoppers see new prices straight away, including items already in their carts. A payment that has already started keeps the price it started with.</p>
        <div class="admin-toolbar">
          <input type="search" id="prSearch" placeholder="Search products\u2026" class="admin-search">
          <input type="text" id="prNote" maxlength="200" placeholder="Reason for the change (optional)" class="admin-note">
        </div>
        <div class="admin-bulk">
          <strong>Change many at once</strong>
          <select id="bulkMode" aria-label="How to change">
            <option value="inc%">Increase by %</option>
            <option value="dec%">Decrease by %</option>
            <option value="add">Add \u20B9</option>
            <option value="sub">Subtract \u20B9</option>
            <option value="set">Set all to \u20B9</option>
          </select>
          <input type="number" id="bulkVal" min="0" step="0.01" placeholder="Amount" aria-label="Amount">
          <select id="bulkRound" aria-label="Rounding">
            <option value="1">Round to whole \u20B9</option>
            <option value="0.01">Keep paise</option>
          </select>
          <button type="button" class="btn-small btn-ghost" id="bulkApply">Apply to products shown below</button>
        </div>
        <div class="admin-table-wrap">
          <table class="admin-table">
            <thead><tr><th>Product</th><th class="num">Current</th><th class="num">New price (\u20B9)</th><th class="num">Change</th></tr></thead>
            <tbody id="prBody">${list.map((p) => `
              <tr data-id="${p.id}">
                <td class="admin-prod">${thumb(p)}<div><strong>${esc(p.name)}</strong>${variantBadge(p)}
                  <div class="admin-muted">${esc(p.sku || '')}${p.active ? '' : ' \u00B7 <span class="admin-flag">hidden</span>'}</div></div></td>
                <td class="num">${rupees(p.price)}</td>
                <td class="num"><input type="number" class="admin-price-in" min="0.01" step="0.01" value="${p.price}" data-old="${p.price}" aria-label="New price for ${esc(p.name)}"></td>
                <td class="num" data-delta></td>
              </tr>`).join('')}</tbody>
          </table>
        </div>
        <div class="admin-product-actions" style="margin-top:14px;">
          <button class="btn-small" id="prSave" disabled>Save changes</button>
          <button class="btn-small btn-ghost" id="prUndo" disabled>Discard</button>
          <span id="prStatus" class="admin-muted"></span>
        </div>
      </div>`;

    const rows = () => [...document.querySelectorAll('#prBody tr')];
    const cents = (n) => Math.round(n * 100) / 100;

    function refresh(tr) {
      const input = $('.admin-price-in', tr);
      const old = parseFloat(input.dataset.old);
      const val = parseFloat(input.value);
      const cell = $('[data-delta]', tr);
      const invalid = !(val > 0) || val > 1000000;
      const changed = !invalid && Math.abs(val - old) >= 0.005;
      tr.classList.toggle('admin-row-changed', changed);
      input.classList.toggle('admin-invalid', invalid);
      tr.dataset.state = invalid ? 'invalid' : changed ? 'changed' : '';
      if (invalid) cell.innerHTML = '<span class="admin-flag">invalid</span>';
      else if (!changed) cell.textContent = '';
      else {
        const diff = cents(val - old);
        const pct = (diff / old) * 100;
        cell.innerHTML = `<span class="${diff < 0 ? 'neg' : 'pos'}">${diff > 0 ? '+' : '\u2212'}${rupees(Math.abs(diff))} (${diff > 0 ? '+' : '\u2212'}${Math.abs(pct).toFixed(pct % 1 ? 1 : 0)}%)</span>`;
      }
    }

    function summarize() {
      const changed = rows().filter((r) => r.dataset.state === 'changed').length;
      const invalid = rows().filter((r) => r.dataset.state === 'invalid').length;
      $('#prSave').disabled = !changed || invalid > 0;
      $('#prUndo').disabled = !changed && !invalid;
      $('#prSave').textContent = changed ? `Save ${changed} change${changed === 1 ? '' : 's'}` : 'Save changes';
      $('#prStatus').innerHTML = invalid ? '<span class="admin-flag">Fix the highlighted prices first.</span>'
        : changed ? 'Not saved yet.' : '';
    }

    $('#prBody').addEventListener('input', (e) => {
      const tr = e.target.closest('tr');
      if (!tr) return;
      refresh(tr);
      summarize();
    });

    $('#prSearch').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      rows().forEach((tr) => { tr.style.display = !q || tr.textContent.toLowerCase().includes(q) ? '' : 'none'; });
    });

    $('#bulkApply').addEventListener('click', () => {
      const v = parseFloat($('#bulkVal').value);
      if (!(v >= 0)) return toast('Enter an amount first.', true);
      const mode = $('#bulkMode').value;
      const step = parseFloat($('#bulkRound').value);
      let skipped = 0;
      rows().filter((tr) => tr.style.display !== 'none').forEach((tr) => {
        const input = $('.admin-price-in', tr);
        const old = parseFloat(input.dataset.old);
        let n = { 'inc%': old * (1 + v / 100), 'dec%': old * (1 - v / 100), add: old + v, sub: old - v, set: v }[mode];
        n = step === 1 ? Math.round(n) : cents(n);
        if (!(n > 0)) { skipped++; return; }
        input.value = n;
        refresh(tr);
      });
      summarize();
      if (skipped) toast(`${skipped} product(s) were left alone because the new price would be \u20B90 or less.`, true);
      else toast('Prices filled in below \u2014 check them, then press Save.');
    });

    $('#prUndo').addEventListener('click', () => {
      rows().forEach((tr) => { $('.admin-price-in', tr).value = $('.admin-price-in', tr).dataset.old; refresh(tr); });
      summarize();
    });

    $('#prSave').addEventListener('click', async () => {
      const changes = rows().filter((tr) => tr.dataset.state === 'changed')
        .map((tr) => ({ id: parseInt(tr.dataset.id, 10), price: $('.admin-price-in', tr).value }));
      $('#prSave').disabled = true;
      try {
        const r = await api('POST', '/api/admin/prices', { changes, note: $('#prNote').value.trim() || undefined });
        await loadProducts();
        toast(`Updated ${r.updated} price${r.updated === 1 ? '' : 's'} \u2014 live in the shop now.`);
        renderPrices();
      } catch (err) { fail(err); summarize(); }
    });
  }

  // ---------- products & photos ----------
  // Tick-boxes for a product's categories (it can be in several).
  function categoryPicker(selectedIds) {
    if (!categories.length) {
      return '<div class="admin-wide admin-muted">No categories yet \u2014 add some in the Categories tab.</div>';
    }
    return `<fieldset class="admin-cats admin-wide"><legend>Categories</legend>${categories.map((c) => `
      <label class="admin-check"><input type="checkbox" data-cat value="${c.id}" ${selectedIds.includes(c.id) ? 'checked' : ''}>
        ${esc(c.name)}${c.active ? '' : ' <span class="admin-muted">(hidden)</span>'}</label>`).join('')}</fieldset>`;
  }
  const pickedCategories = (el) => [...el.querySelectorAll('[data-cat]:checked')].map((i) => parseInt(i.value, 10));

  function productCard(p) {
    const photos = p.images.map((im, i) => `
      <div class="admin-photo" data-photo="${im.id}">
        <img src="${esc(encodeURI(im.url))}" alt="">
        ${i === 0 ? '<span class="admin-cover">Cover</span>' : ''}
        <div class="admin-photo-btns">
          <button type="button" data-photo-act="left" title="Move earlier" ${i === 0 ? 'disabled' : ''}>◀</button>
          <button type="button" data-photo-act="right" title="Move later" ${i === p.images.length - 1 ? 'disabled' : ''}>▶</button>
          <button type="button" data-photo-act="crop" title="Crop photo">✂</button>
          <button type="button" data-photo-act="delete" title="Delete photo">✕</button>
        </div>
      </div>`).join('');
    return `
      <details class="admin-product" data-id="${p.id}">
        <summary>
          ${thumb(p)}
          <span class="admin-sum-name"><strong>${esc(p.name)}</strong>${variantBadge(p)}
            <span class="admin-muted">${esc(p.sku || '')}${p.active ? '' : ' · hidden'}</span></span>
          <span class="admin-sum-meta">${p.price == null ? '' : rupees(p.price)} · ${Math.max(p.quantity - p.reserved, 0)} available</span>
        </summary>
        <div class="admin-product-body">
          <div class="admin-photos">${photos || '<span class="admin-muted">No photos yet.</span>'}</div>
          <label class="btn-small btn-ghost admin-upload">+ Add photos
            <input type="file" accept="image/jpeg,image/png,image/webp" multiple data-upload hidden>
          </label>
          <div class="admin-form-grid">
            <label>Name<input type="text" data-f="name" maxlength="120" value="${esc(p.name)}"></label>
            <label>Price (₹)<input type="number" data-f="price" min="0.01" step="0.01" value="${p.price == null ? '' : p.price}"></label>
            <label>Colour<input type="text" data-f="colour" maxlength="60" value="${esc(p.colour || '')}"></label>
            <label>Size tag <span class="admin-muted">(e.g. 100 ml, 200 GM)</span><input type="text" data-f="size" maxlength="40" value="${esc(p.size || '')}"></label>
            <label>Group <span class="admin-muted">(e.g. Lip Tints)</span><input type="text" data-f="group" maxlength="60" value="${esc(p.group || '')}"></label>
            <label class="admin-check"><input type="checkbox" data-f="active" ${p.active ? 'checked' : ''}> Visible in the shop</label>
            ${categoryPicker((p.categories || []).map((c) => c.id))}
            <label class="admin-wide">Page address <span class="admin-muted">/products/<strong data-slug-show>${esc(p.slug || '')}</strong>.html</span>
              <span class="admin-slug-row">
                <input type="text" data-f="slug" maxlength="100" value="${esc(p.slug || '')}">
                <button type="button" class="btn-small btn-ghost" data-slug-from-name title="Rebuild the address from the product name">From name</button>
              </span>
              <span class="admin-muted">Changing it breaks old links to this page. A number (-2, -3\u2026) is added if another product already uses it.</span>
            </label>
            <label class="admin-wide">Description<textarea data-f="description" rows="3" maxlength="2000">${esc(p.description)}</textarea></label>
          </div>
          <div class="admin-variant-new admin-form-grid" hidden>
            <p class="admin-wide admin-muted">A variant is a copy of this product (photos, description, price, categories) that differs only by <strong>title</strong>, <strong>tag</strong> and <strong>price</strong>. Its tag appears on the product page next to the other variants' tags. It gets its own stock and page.</p>
            <label>Title<input type="text" data-nv="name" maxlength="120" value="${esc(p.name)}"></label>
            <label>Tag * <span class="admin-muted">(e.g. 200 ml)</span><input type="text" data-nv="tag" maxlength="40"></label>
            <label>Price (\u20b9) *<input type="number" data-nv="price" min="0.01" step="0.01" value="${p.price == null ? '' : p.price}"></label>
            <label>Starting stock<input type="number" data-nv="qty" min="0" step="1" value="0"></label>
            <div class="admin-wide"><button type="button" class="btn-small" data-create-variant>Create variant</button></div>
          </div>
          <div class="admin-product-actions">
            <button type="button" class="btn-small" data-save>Save changes</button>
            <button type="button" class="btn-small btn-ghost" data-add-variant title="Create a linked copy of this product that differs only by title and tag">+ Add variant</button>
            <button type="button" class="btn-small btn-danger" data-delete>Delete product</button>
            ${p.slug ? `<a class="admin-muted" href="/products/${esc(p.slug)}.html" target="_blank" rel="noopener">View page ↗</a>` : ''}
          </div>
        </div>
      </details>`;
  }

  // The product list with variants gathered together in one outlined box per group
  // (placed where the group's first product is in the shop order).
  function groupedProductCards() {
    const out = [];
    const done = new Set();
    products.forEach((p) => {
      if (!isVariant(p)) { out.push(productCard(p)); return; }
      if (done.has(p.group)) return;
      done.add(p.group);
      const members = products.filter((x) => x.group === p.group);
      out.push(`<section class="admin-variant-group">
        <div class="admin-vg-title">Variants: ${esc(p.group)} <span>(${members.length} products)</span></div>
        ${members.map(productCard).join('')}
      </section>`);
    });
    return out.join('');
  }

  // "Add sample products": ready-made products (with pictures) so a new store can see itself filled, removable in one click.
  async function drawSampleBox() {
    const box = $('#sampleBox');
    if (!box) return;
    let st;
    try { st = await api('GET', '/api/admin/sample-products'); } catch (e) { return; }
    if (!st.count && products.length > 0) return; // a store with its own products doesn't need the offer
    box.hidden = false;
    box.innerHTML = st.count
      ? `<h2>Sample products</h2><p class="admin-muted">${st.count} sample products are in your store so you can see how it looks. Remove them when you are ready to add your own.</p>
         <button type="button" class="btn-small btn-ghost" id="sampleRemove">Remove sample products</button>`
      : `<h2>Start with sample products</h2><p class="admin-muted">Not sure how your store will look with products in it? Add ${st.available} ready-made sample products, with pictures, prices and categories. You can edit or remove them any time.</p>
         <button type="button" class="btn-small" id="sampleAdd">Add sample products</button>`;
    const run = (id, method, msg) => { const b = $(id); if (!b) return; b.addEventListener('click', async () => {
      b.disabled = true;
      try { const r = await api(method, '/api/admin/sample-products'); toast(msg(r)); await loadProducts(); refreshOrderBadge(); renderProducts(); } catch (err) { b.disabled = false; fail(err); }
    }); };
    run('#sampleAdd', 'POST', (r) => `${r.added} sample products added.`);
    run('#sampleRemove', 'DELETE', (r) => `${r.removed} sample products removed.`);
  }

  function renderProducts() {
    $('#adminPanel').innerHTML = `
      <div class="admin-card">
        <button class="btn-small" id="newToggle">+ Add product</button>
        <form id="newForm" class="admin-new" hidden>
          <h2>New product</h2>
          <div class="admin-form-grid">
            <label>Name * <span class="admin-muted" id="nSlug"></span><input type="text" id="nName" maxlength="120" required></label>
            <label>Price (₹) *<input type="number" id="nPrice" min="0.01" step="0.01" required></label>
            <label>Starting stock<input type="number" id="nQty" min="0" step="1" value="1"></label>
            <label>Colour<input type="text" id="nColour" maxlength="60"></label>
            <label>Size tag <span class="admin-muted">(e.g. 100 ml, 200 GM)</span><input type="text" id="nSize" maxlength="40"></label>
            <label>Group <span class="admin-muted">(e.g. Lip Tints)</span><input type="text" id="nGroup" maxlength="60"></label>
            ${categoryPicker([])}
            <label class="admin-wide">Description<textarea id="nDesc" rows="3" maxlength="2000"></textarea></label>
            <label class="admin-wide">Photos <span class="admin-muted">(the first is the cover; JPG, PNG or WebP)</span>
              <input type="file" id="nPhotos" accept="image/jpeg,image/png,image/webp" multiple></label>
            <div class="admin-wide">
              <div class="admin-photos" id="nPreview"></div>
              <p class="admin-muted" id="nPreviewHint">Each photo opens a crop window when you pick it. You can re-crop, reorder or remove it here before creating the product.</p>
            </div>
          </div>
          <button type="submit" class="btn-small" id="nSubmit">Create product</button>
        </form>
      </div>
      <div class="admin-card" id="sampleBox" hidden></div>
      <div id="prodList">${groupedProductCards()}</div>`;
    drawSampleBox();

    $('#newToggle').addEventListener('click', () => { const f = $('#newForm'); f.hidden = !f.hidden; });

    // Show the page address the name will get (with -2, -3\u2026 if it's taken) while typing.
    let slugTimer;
    $('#nName').addEventListener('input', (e) => {
      clearTimeout(slugTimer);
      const name = e.target.value.trim();
      if (!name) { $('#nSlug').textContent = ''; return; }
      slugTimer = setTimeout(async () => {
        try {
          const { slug } = await api('GET', '/api/admin/slug-preview?name=' + encodeURIComponent(name));
          if (e.target.value.trim() === name) $('#nSlug').textContent = `\u2192 /products/${slug}.html`;
        } catch (err) { /* preview only */ }
      }, 350);
    });

    // Photos for the product being created: cropped as soon as they're picked,
    // uploaded only when "Create product" is clicked.
    let pending = []; // [{ blob, reduced, url }]
    function drawPending() {
      $('#nPreview').innerHTML = pending.map((x, i) => `
        <div class="admin-photo" data-i="${i}">
          <img src="${x.url}" alt="">
          ${i === 0 ? '<span class="admin-cover">Cover</span>' : ''}
          <div class="admin-photo-btns">
            <button type="button" data-pend="left" title="Move earlier" ${i === 0 ? 'disabled' : ''}>\u25c0</button>
            <button type="button" data-pend="right" title="Move later" ${i === pending.length - 1 ? 'disabled' : ''}>\u25b6</button>
            <button type="button" data-pend="crop" title="Crop photo">\u2702</button>
            <button type="button" data-pend="remove" title="Remove photo">\u2715</button>
          </div>
        </div>`).join('');
      $('#nPreviewHint').style.display = pending.length ? 'none' : '';
    }
    $('#nPhotos').addEventListener('change', async (e) => {
      const files = [...e.target.files];
      e.target.value = ''; // so the same file can be picked again
      if (!files.length) return;
      try {
        if (pending.length + files.length > 10) throw new Error('A product can have up to 10 photos.');
        const prepared = await preparePhotos(files);
        pending = pending.concat(prepared.map((r) => ({ ...r, url: URL.createObjectURL(r.blob) })));
        drawPending();
      } catch (err) { if (err.message !== 'cancelled') fail(err); }
    });
    $('#nPreview').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-pend]');
      if (!btn) return;
      const i = parseInt(btn.closest('.admin-photo').dataset.i, 10);
      const act = btn.dataset.pend;
      if (act === 'remove') {
        URL.revokeObjectURL(pending[i].url);
        pending.splice(i, 1);
      } else if (act === 'left' || act === 'right') {
        const j = act === 'left' ? i - 1 : i + 1;
        [pending[i], pending[j]] = [pending[j], pending[i]];
      } else if (act === 'crop') {
        try {
          const b = pending[i].blob;
          const r = await cropPhoto(new File([b], 'photo-' + (i + 1), { type: b.type }), 1, 1, { recrop: true });
          if (!r) return;
          URL.revokeObjectURL(pending[i].url);
          pending[i] = { ...r, url: URL.createObjectURL(r.blob) };
          if (r.reduced) toast(`Saved at slightly lower quality to fit ${mb(MAX_PHOTO_BYTES)}.`, true);
        } catch (err) { if (err.message !== 'cancelled') fail(err); return; }
      }
      drawPending();
    });

    $('#newForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#nSubmit');
      btn.disabled = true;
      try {
        const { product } = await api('POST', '/api/admin/products', {
          name: $('#nName').value, price: $('#nPrice').value, quantity: $('#nQty').value || '0',
          category_ids: pickedCategories($('#newForm')), colour: $('#nColour').value, size: $('#nSize').value, group: $('#nGroup').value,
          description: $('#nDesc').value
        });
        if (pending.length) await uploadPrepared(product.id, pending);
        pending.forEach((x) => URL.revokeObjectURL(x.url));
        pending = [];
        await loadProducts();
        toast(`Created ${product.sku} at /products/${product.slug}.html \u2014 it's live, at the top of the shop.`);
        renderProducts();
      } catch (err) { if (err.message !== 'cancelled') fail(err); }
      btn.disabled = false;
    });

    const list = $('#prodList');

    list.addEventListener('change', async (e) => {
      const input = e.target.closest('[data-upload]');
      if (!input || !input.files.length) return;
      const id = parseInt(input.closest('.admin-product').dataset.id, 10);
      const files = [...input.files];
      try {
        const n = await uploadPhotos(id, files);
        await refreshProduct(id);
        toast(`Added ${n} photo${n === 1 ? '' : 's'}.`);
      } catch (err) { if (err.message !== 'cancelled') fail(err); await refreshProduct(id); }
      input.value = ''; // so the same file can be picked again
    });

    list.addEventListener('click', async (e) => {
      const card = e.target.closest('.admin-product');
      if (!card) return;
      const id = parseInt(card.dataset.id, 10);
      const p = products.find((x) => x.id === id);

      const photoBtn = e.target.closest('[data-photo-act]');
      if (photoBtn) {
        const photoId = parseInt(photoBtn.closest('.admin-photo').dataset.photo, 10);
        const ids = p.images.map((im) => im.id);
        const i = ids.indexOf(photoId);
        try {
          if (photoBtn.dataset.photoAct === 'crop') {
            const im = p.images.find((x) => x.id === photoId);
            const blob = await (await fetch(im.url, { credentials: 'same-origin' })).blob();
            if (!PHOTO_TYPE_RE.test(blob.type)) throw new Error("Couldn't load that photo to crop it.");
            const result = await cropPhoto(new File([blob], decodeURIComponent(im.url.split('/').pop()), { type: blob.type }), 1, 1, { recrop: true });
            if (!result) return;
            toast('Saving crop\u2026');
            await api('POST', `/api/admin/images/${photoId}/replace`, { data: await blobToBase64(result.blob) });
            toast(result.reduced ? `Saved, at slightly lower quality to fit ${mb(MAX_PHOTO_BYTES)}.` : 'Photo cropped.');
          } else if (photoBtn.dataset.photoAct === 'delete') {
            if (!confirm('Delete this photo?')) return;
            await api('DELETE', `/api/admin/images/${photoId}`);
          } else {
            const j = photoBtn.dataset.photoAct === 'left' ? i - 1 : i + 1;
            [ids[i], ids[j]] = [ids[j], ids[i]];
            await api('PUT', `/api/admin/products/${id}/images/order`, { ids });
          }
          await refreshProduct(id);
        } catch (err) { if (err.message !== 'cancelled') fail(err); }
        return;
      }

      if (e.target.closest('[data-slug-from-name]')) {
        const name = card.querySelector('[data-f=name]').value.trim();
        if (!name) return toast('Enter a name first.', true);
        try {
          const { slug } = await api('GET', `/api/admin/slug-preview?name=${encodeURIComponent(name)}&except=${id}`);
          card.querySelector('[data-f=slug]').value = slug;
          card.querySelector('[data-slug-show]').textContent = slug;
        } catch (err) { fail(err); }
        return;
      }

      if (e.target.closest('[data-add-variant]')) {
        const box = card.querySelector('.admin-variant-new');
        box.hidden = !box.hidden;
        if (!box.hidden) card.querySelector('[data-nv=tag]').focus();
        return;
      }
      if (e.target.closest('[data-create-variant]')) {
        const val = (k) => card.querySelector(`[data-nv=${k}]`).value;
        try {
          const r = await api('POST', `/api/admin/products/${id}/variant`, { name: val('name'), size: val('tag'), price: val('price'), quantity: val('qty') || '0' });
          await loadProducts();
          toast(`Variant "${r.product.size}" created (${r.product.sku}). Set its stock in Inventory if needed.`);
          renderProducts();
        } catch (err) { fail(err); }
        return;
      }

      if (e.target.closest('[data-delete]')) {
        if (!confirm(`Delete "${p.name}" permanently?\n\nIts photos and stock record are removed too. Past orders are not affected. (To just take it off the shop for now, untick "Visible in the shop" instead.)`)) return;
        try {
          const r = await api('DELETE', `/api/admin/products/${id}`);
          await loadProducts();
          toast(`Deleted "${r.removed}".`);
          renderProducts();
        } catch (err) { fail(err); }
        return;
      }

      if (e.target.closest('[data-save]')) {
        const get = (f) => card.querySelector(`[data-f=${f}]`);
        try {
          const r = await api('PUT', `/api/admin/products/${id}`, {
            name: get('name').value, price: get('price').value, category_ids: pickedCategories(card),
            colour: get('colour').value, size: get('size').value, group: get('group').value, description: get('description').value,
            active: get('active').checked, slug: get('slug').value
          });
          const regroup = (p.group || '') !== get('group').value.trim();
          await refreshProduct(id);
          if (regroup) renderProducts(); // the product moves into / out of a variants box
          toast(r.slugChanged ? `Saved. New page address: /products/${r.slug}.html` : 'Saved.');
        } catch (err) { fail(err); }
      }
    });
  }

  // Redraws one product card (keeping it open) after a change.
  async function refreshProduct(id) {
    await loadProducts();
    const old = document.querySelector(`.admin-product[data-id="${id}"]`);
    const p = products.find((x) => x.id === id);
    if (!old || !p) return renderProducts();
    const open = old.open;
    old.outerHTML = productCard(p);
    const fresh = document.querySelector(`.admin-product[data-id="${id}"]`);
    if (fresh) fresh.open = open;
  }

  // ---------- categories ----------
  // ---------- Delivery charges ----------
  async function renderDelivery() {
    const panel = $('#adminPanel');
    panel.innerHTML = '<p class="cart-empty">Loading\u2026</p>';
    let c;
    try { c = await api('GET', '/api/admin/shipping'); } catch (err) { panel.innerHTML = ''; return fail(err); }
    panel.innerHTML = `
      <div class="admin-card">
        <h2>Delivery charges</h2>
        <p class="admin-muted">One delivery charge is added to each order (not per item), based on the state of the delivery PIN code. Enter <strong>0</strong> for free delivery. Changes apply to new checkouts straight away; orders already placed keep the charge they were paid with.</p>
        <form id="shipForm">
          <label class="site-field"><span class="site-label">Maharashtra &amp; Gujarat (\u20b9)</span>
            <input type="number" id="shipReduced" min="0" max="10000" step="0.01" value="${c.reduced}" required></label>
          <label class="site-field"><span class="site-label">All other states (\u20b9)</span>
            <input type="number" id="shipStandard" min="0" max="10000" step="0.01" value="${c.standard}" required></label>
          <button type="submit" class="btn-small">Save delivery charges</button>
        </form>
      </div>`;
    $('#shipForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const saved = await api('PUT', '/api/admin/shipping', { reduced: $('#shipReduced').value, standard: $('#shipStandard').value });
        toast(`Saved: \u20b9${saved.reduced} (MH & GJ), \u20b9${saved.standard} (other states).`);
      } catch (err) { fail(err); }
    });
  }

  // ---------- Themes ----------
  // Pick a look for the storefront. A theme only changes presentation (colours, fonts, spacing, which
  // homepage sections show); products, cart, checkout and orders are the same for every theme.
  // The preview is the real storefront, with this store's own products, in an iframe: edits are sent to it
  // live, nothing is saved until "Save draft", and nothing reaches visitors until "Publish".
  let ts = null;                                   // server state: themes, schema, published, draft, previous
  let edit = null;                                 // { id, settings } being customized
  let editDirty = false;
  const themeFilter = { q: '', mode: '', layout: '' };
  let previewPage = '/index.html';
  let previewDevice = 'mobile';

  const themeMeta = (id) => ts.themes.find((t) => t.id === id);
  const sameTheme = (a, b) => !!a && !!b && a.id === b.id && JSON.stringify(a.settings || {}) === JSON.stringify(b.settings || {});

  // A confirmation that only a typed word can pass: the red button stays disabled until the box says exactly
  // `word`. Resolves true if confirmed, false if cancelled (button, Escape, or a click outside).
  function typedConfirm({ title, text, word, button }) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'admin-modal-overlay';
      overlay.innerHTML = `
        <div class="admin-modal" role="dialog" aria-modal="true" aria-labelledby="tcTitle">
          <h2 id="tcTitle">${esc(title)}</h2>
          <p class="admin-muted" style="font-size:.88rem;line-height:1.6;">${esc(text)}</p>
          <label class="site-label" for="tcInput" style="margin-top:14px;">Type <strong>${esc(word)}</strong> to confirm</label>
          <input type="text" id="tcInput" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(word)}">
          <div class="admin-modal-actions">
            <button type="button" class="btn-small btn-ghost" id="tcCancel">Cancel</button>
            <button type="button" class="btn-small btn-danger" id="tcGo" disabled>${esc(button)}</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      const input = overlay.querySelector('#tcInput'), go = overlay.querySelector('#tcGo');
      const close = (result) => { document.removeEventListener('keydown', onKey); overlay.remove(); resolve(result); };
      const onKey = (e) => { if (e.key === 'Escape') close(false); };
      document.addEventListener('keydown', onKey);
      input.addEventListener('input', () => { go.disabled = input.value.trim().toLowerCase() !== word; });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !go.disabled) close(true); });
      go.addEventListener('click', () => { if (!go.disabled) close(true); });
      overlay.querySelector('#tcCancel').addEventListener('click', () => close(false));
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(false); });
      input.focus();
    });
  }

  // True if there is anything for "reset" to undo.
  const themeIsCustomized = () => ts.published.id !== 'aurora' || Object.keys(ts.published.settings || {}).length > 0 || !!ts.draft || !!ts.previous;

  async function resetTheme() {
    const ok = await typedConfirm({
      title: 'Reset your store to its original look?',
      text: 'This puts your store back to the original theme (Aurora) with no customizations. It permanently removes your current theme and its settings, your saved draft and your previous-theme history, and the change is live straight away. Your products, orders, logo, accent colour and homepage text are not touched.',
      word: 'delete', button: 'Reset to original look'
    });
    if (!ok) return;
    try {
      ts = await api('POST', '/api/admin/themes/reset', { confirm: 'delete' });
      edit = null; editDirty = false;
      toast('Your store is back to its original look.');
      themeGallery();
    } catch (err) { fail(err); }
  }

  async function renderThemes() {
    const panel = $('#adminPanel');
    panel.innerHTML = '<p class="cart-empty">Loading…</p>';
    try { ts = await api('GET', '/api/admin/themes'); } catch (err) { panel.innerHTML = ''; return fail(err); }
    themeGallery();
  }

  // The little storefront mock-up on each card, drawn from the theme's own colours.
  function themeThumb(t) {
    const p = t.preview;
    return `<div class="theme-thumb" style="background:${esc(p.bg)}">
      <div class="tt-bar"><i style="background:${esc(p.text)}"></i><b style="background:${esc(p.text)}"></b><b style="background:${esc(p.text)}"></b></div>
      <div class="tt-hero" style="background:linear-gradient(135deg,${esc(p.accent)},${esc(p.surface)})"><span style="background:${esc(p.accent)}"></span></div>
      <div class="tt-row">${[0, 1, 2].map(() => `<div style="background:${esc(p.surface)};border-color:${esc(p.text)}22"><i style="background:${esc(p.accent)}"></i><b style="background:${esc(p.text)}"></b></div>`).join('')}</div>
    </div>`;
  }

  function themeGallery() {
    const panel = $('#adminPanel');
    const live = themeMeta(ts.published.id), draft = ts.draft && themeMeta(ts.draft.id);
    const layouts = [...new Set(ts.themes.map((t) => t.layout))];
    panel.innerHTML = `
      <div class="admin-card">
        <h2>Themes</h2>
        <p class="admin-muted">Choose how your store looks. Your products, prices, cart and checkout stay exactly the same, only the design changes. Try any theme with your own products before it goes live.</p>
        <p class="theme-status">
          <span class="theme-pill live">Live: ${esc(live.name)}</span>
          ${draft ? `<span class="theme-pill draft">Draft: ${esc(draft.name)} (not published)</span>` : ''}
          ${ts.previous ? '<button type="button" class="btn-link" id="thRestore">Restore the previous theme</button>' : ''}
          <button type="button" class="btn-small btn-danger" id="thReset" style="margin-left:auto;" ${themeIsCustomized() ? '' : 'disabled title="Your store already has its original look"'}>Reset to original look</button>
        </p>
        <div class="theme-filters">
          <input type="search" id="thSearch" class="admin-search" placeholder="Search themes (try “dark”, “minimal”, “serif”)" value="${esc(themeFilter.q)}" aria-label="Search themes">
          <div class="theme-chips" role="group" aria-label="Filter themes">
            ${[['', 'All'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button type="button" class="category-chip ${themeFilter.mode === v && !themeFilter.layout ? 'active' : ''}" data-mode="${v}">${l}</button>`).join('')}
            ${layouts.map((l) => `<button type="button" class="category-chip ${themeFilter.layout === l ? 'active' : ''}" data-layout="${esc(l)}">${esc(l)}</button>`).join('')}
          </div>
        </div>
        <div class="theme-grid" id="thGrid"></div>
      </div>`;
    drawThemeGrid();
    $('#thSearch').addEventListener('input', (e) => { themeFilter.q = e.target.value; drawThemeGrid(); });
    panel.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { themeFilter.mode = b.dataset.mode; themeFilter.layout = ''; themeGallery(); }));
    panel.querySelectorAll('[data-layout]').forEach((b) => b.addEventListener('click', () => { themeFilter.layout = themeFilter.layout === b.dataset.layout ? '' : b.dataset.layout; themeFilter.mode = ''; themeGallery(); }));
    const r = $('#thRestore');
    if (r) r.addEventListener('click', restoreTheme);
    $('#thReset').addEventListener('click', resetTheme);
  }

  function drawThemeGrid() {
    const q = themeFilter.q.trim().toLowerCase();
    const list = ts.themes.filter((t) => (!themeFilter.mode || t.mode === themeFilter.mode) && (!themeFilter.layout || t.layout === themeFilter.layout)
      && (!q || [t.name, t.layout, t.mode, t.blurb, ...t.features].join(' ').toLowerCase().includes(q)));
    $('#thGrid').innerHTML = list.length ? list.map((t) => `
      <article class="theme-card">
        ${themeThumb(t)}
        <div class="theme-card-body">
          <h3>${esc(t.name)} ${ts.published.id === t.id ? '<span class="theme-pill live">Live</span>' : ''}${ts.draft && ts.draft.id === t.id ? '<span class="theme-pill draft">Draft</span>' : ''}</h3>
          <p class="theme-meta">${esc(t.layout)} · ${t.mode === 'dark' ? 'Dark' : 'Light'}${t.mobile ? ' · Mobile ready' : ''}</p>
          <p class="admin-muted">${esc(t.blurb)}</p>
          <ul class="theme-features">${t.features.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
          <p class="theme-license">${esc(t.license)}</p>
          <button type="button" class="btn-small" data-open="${esc(t.id)}">Preview &amp; customize</button>
        </div>
      </article>`).join('') : '<p class="cart-empty">No theme matches that search. Clear the search or pick “All”.</p>';
    $('#thGrid').querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openThemeEditor(b.dataset.open)));
  }

  function openThemeEditor(id) {
    // start from the draft if it is this theme, else from the live settings if it is this theme, else a clean slate
    const from = ts.draft && ts.draft.id === id ? ts.draft : (ts.published.id === id ? ts.published : { id, settings: {} });
    edit = { id, settings: JSON.parse(JSON.stringify(from.settings || {})) };
    editDirty = false;
    previewDevice = 'mobile'; // most shoppers are on a phone, so previews start there
    themeEditor();
  }

  // What the preview frame needs to draw the theme (it can't ask the server about unsaved edits).
  function previewPayload() {
    const meta = themeMeta(edit.id), s = edit.settings;
    const fonts = [...new Set([meta.defaults.heading_font, meta.defaults.body_font, s.heading_font, s.body_font].filter(Boolean))];
    return { id: meta.id, mode: meta.mode, settings: s, defaults: meta.defaults, fonts: fonts.map((n) => ts.fontUrls[n]).filter(Boolean) };
  }
  // The preview shows the storefront at a true desktop width (so it gets the desktop layout) scaled down to fit
  // the column, or at phone width. Without this a narrow column would always show the mobile layout.
  function fitFrame() {
    const wrap = document.querySelector('.theme-frame-wrap'), f = $('#thFrame');
    if (!wrap || !f) return;
    if (previewDevice === 'mobile') {
      const h = Math.max(480, Math.min(780, window.innerHeight - 170));
      const k = Math.min(1, (wrap.parentNode.clientWidth || 390) / 390);
      wrap.style.width = Math.round(390 * k) + 'px'; wrap.style.height = Math.round(h * k) + 'px';
      f.style.width = '390px'; f.style.height = h + 'px'; f.style.transform = k < 1 ? `scale(${k})` : '';
      return;
    }
    const k = Math.min(1, wrap.parentNode.clientWidth / 1280);
    const h = Math.round(Math.max(560, window.innerHeight * 0.74) / k);
    wrap.style.width = '100%'; wrap.style.height = Math.round(h * k) + 'px';
    f.style.width = '1280px'; f.style.height = h + 'px'; f.style.transform = `scale(${k})`;
  }
  function pushPreview() {
    const f = $('#thFrame');
    if (f && f.contentWindow) f.contentWindow.postMessage({ type: 'ys-theme', theme: previewPayload() }, location.origin);
  }

  function themeEditor() {
    const panel = $('#adminPanel');
    const meta = themeMeta(edit.id);
    const sch = ts.schema, s = edit.settings;
    const liveSame = sameTheme(edit, ts.published);
    const control = (key) => {
      const d = sch[key], def = meta.defaults[key];
      const id = 'th_' + key;
      if (d.type === 'color') {
        return `<div class="site-field"><label class="site-label" for="${id}">${esc(d.label)}</label>
          <div class="theme-color"><input type="color" id="${id}" data-k="${key}" value="${esc(s[key] || def || '#7d5fbf')}">
          <span class="admin-muted" data-label="${key}">${s[key] ? esc(s[key]) : 'Theme colour'}</span>
          <button type="button" class="btn-link" data-reset="${key}" ${s[key] ? '' : 'hidden'}>Use the theme’s colour</button></div></div>`;
      }
      if (d.type === 'enum') {
        const name = (v) => (d.names && d.names[v]) || v;
        return `<div class="site-field"><label class="site-label" for="${id}">${esc(d.label)}</label>
          <select id="${id}" data-k="${key}"><option value="">Theme default${def ? ' (' + esc(name(def)) + ')' : ''}</option>
          ${d.options.map((o) => `<option value="${esc(o)}" ${String(s[key]) === o ? 'selected' : ''}>${esc(name(o))}</option>`).join('')}</select></div>`;
      }
      if (d.type === 'bool') {
        return `<label class="admin-check"><input type="checkbox" data-k="${key}" ${s[key] === false ? '' : 'checked'}> ${esc(d.label)}</label>`;
      }
      return `<div class="site-field"><label class="site-label" for="${id}">${esc(d.label)}</label>
        <input type="text" id="${id}" data-k="${key}" maxlength="${d.max}" value="${esc(s[key] || '')}" placeholder="${key === 'hero_link' ? 'e.g. /?category=skincare or https://…' : 'e.g. Free delivery on orders over ₹999'}"></div>`;
    };
    const pages = [['/index.html', 'Home'], ...(products.find((p) => p.active) ? [['/products/' + products.find((p) => p.active).slug, 'A product page']] : []), ['/cart.html', 'Cart'], ['/login.html', 'Login']];
    panel.innerHTML = `
      <div class="theme-editor">
        <div class="theme-controls admin-card">
          <p><button type="button" class="btn-link" id="thBack">← All themes</button> <button type="button" class="btn-small preview-jump" id="thJump">See preview ↓</button></p>
          <h2>${esc(meta.name)}</h2>
          <p class="theme-meta">${esc(meta.layout)} · ${meta.mode === 'dark' ? 'Dark' : 'Light'} · Mobile ready</p>
          <div class="site-field"><label class="site-label" for="thSwitch">Theme</label>
            <select id="thSwitch">${ts.themes.map((t) => `<option value="${esc(t.id)}" ${t.id === edit.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>
            <p class="admin-muted">Switching theme clears your customizations below.</p></div>
          <h3 class="theme-h3">Customize</h3>
          ${[['Colours and fonts', ['accent', 'heading_font', 'body_font']],
             ['Announcement', ['announcement']],
             ['Products', ['card', 'btn_style', 'show_buy_now', 'radius', 'show_badges']]].map(([h, keys]) => `<h4 class="theme-h4">${h}</h4>${keys.map(control).join('')}`).join('')}
          <p class="admin-muted">The banner, categories and the order of your homepage sections are in <strong>Store Design</strong>. Banner pictures are in <strong>Homepage content</strong>.</p>
          <p class="admin-muted">Your logo and homepage text are in <strong>Site content</strong>. They work with every theme.</p>
          <div class="theme-actions">
            <button type="button" class="btn-small" id="thSave" ${editDirty ? '' : 'disabled'}>Save draft</button>
            <button type="button" class="btn-small" id="thPublish" ${liveSame && !editDirty ? 'disabled' : ''}>Publish…</button>
          </div>
          <p class="theme-hint" id="thHint">${editDirty ? 'You have unsaved changes.' : (liveSame ? 'This is your live theme.' : (ts.draft && ts.draft.id === edit.id ? 'Draft saved. Visitors still see your live theme.' : 'Not saved yet. Visitors still see your live theme.'))}</p>
          <p class="theme-links">
            ${ts.draft ? '<button type="button" class="btn-link" id="thDiscard">Discard draft</button>' : ''}
            ${ts.previous ? '<button type="button" class="btn-link" id="thRestore">Restore the previous theme</button>' : ''}
            ${themeIsCustomized() ? '<button type="button" class="btn-link theme-danger-link" id="thReset">Reset to original look\u2026</button>' : ''}
          </p>
        </div>
        <div class="theme-preview">
          <div class="theme-preview-bar">
            <select id="thPage" aria-label="Preview page">${pages.map(([u, l]) => `<option value="${esc(u)}" ${u === previewPage ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
            <div class="theme-devices" role="group" aria-label="Preview size">
              <button type="button" class="${previewDevice === 'desktop' ? 'active' : ''}" data-device="desktop">Desktop</button>
              <button type="button" class="${previewDevice === 'mobile' ? 'active' : ''}" data-device="mobile">Mobile</button>
            </div>
          </div>
          <div class="theme-frame-wrap ${previewDevice}">
            <iframe id="thFrame" name="ys-preview" src="${esc(previewPage)}" title="Store preview" loading="eager"></iframe>
          </div>
          <p class="admin-muted">This is your real store with your own products. Nothing here is live until you publish.</p>
        </div>
      </div>`;

    const frame = $('#thFrame');
    frame.addEventListener('load', () => { pushPreview(); setTimeout(pushPreview, 700); });
    fitFrame();
    if (!window.ffThemeResize) { window.ffThemeResize = true; window.addEventListener('resize', () => fitFrame()); }

    const changed = () => {
      editDirty = true;
      $('#thSave').disabled = false; $('#thPublish').disabled = false;
      $('#thHint').textContent = 'You have unsaved changes.';
      pushPreview();
    };
    panel.querySelectorAll('[data-k]').forEach((el) => {
      const key = el.dataset.k;
      const apply = () => {
        if (el.type === 'checkbox') { if (el.checked) delete edit.settings[key]; else edit.settings[key] = false; }
        else if (el.value === '') delete edit.settings[key];
        else edit.settings[key] = el.value;
        if (el.type === 'color') {
          panel.querySelector(`[data-label="${key}"]`).textContent = edit.settings[key] || 'Theme colour';
          panel.querySelector(`[data-reset="${key}"]`).hidden = !edit.settings[key];
        }
        changed();
      };
      el.addEventListener(el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'color') ? 'input' : 'change', apply);
    });
    panel.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', () => {
      const key = b.dataset.reset;
      delete edit.settings[key];
      const input = panel.querySelector(`[data-k="${key}"]`);
      input.value = meta.defaults[key] || '#7d5fbf';
      panel.querySelector(`[data-label="${key}"]`).textContent = 'Theme colour';
      b.hidden = true;
      changed();
    }));
    $('#thJump').addEventListener('click', () => document.querySelector('.theme-preview').scrollIntoView({ behavior: 'smooth' }));
    $('#thSwitch').addEventListener('change', (e) => { edit = { id: e.target.value, settings: {} }; editDirty = true; themeEditor(); });
    $('#thPage').addEventListener('change', (e) => { previewPage = e.target.value; frame.src = previewPage; });
    panel.querySelectorAll('[data-device]').forEach((b) => b.addEventListener('click', () => {
      previewDevice = b.dataset.device;
      panel.querySelectorAll('[data-device]').forEach((x) => x.classList.toggle('active', x === b));
      panel.querySelector('.theme-frame-wrap').className = 'theme-frame-wrap ' + previewDevice;
      fitFrame();
    }));
    $('#thBack').addEventListener('click', () => { if (editDirty && !confirm('You have unsaved changes. Leave without saving?')) return; themeGallery(); });
    $('#thSave').addEventListener('click', saveThemeDraft);
    $('#thPublish').addEventListener('click', publishTheme);
    const d = $('#thDiscard'); if (d) d.addEventListener('click', discardThemeDraft);
    const r = $('#thRestore'); if (r) r.addEventListener('click', restoreTheme);
    const rs = $('#thReset'); if (rs) rs.addEventListener('click', resetTheme);
  }

  async function saveThemeDraft() {
    try {
      ts = await api('PUT', '/api/admin/themes/draft', { id: edit.id, settings: edit.settings });
      editDirty = false; toast('Draft saved. Your live store has not changed.');
      themeEditor();
    } catch (err) { fail(err); }
  }

  async function publishTheme() {
    const meta = themeMeta(edit.id), live = themeMeta(ts.published.id);
    if (!confirm(`Publish “${meta.name}” to your live store?\n\nEvery visitor will see it straight away. Your products, prices, cart and checkout don’t change, and you can restore “${live.name}” afterwards.`)) return;
    try {
      ts = await api('POST', '/api/admin/themes/publish', { id: edit.id, settings: edit.settings });
      editDirty = false; toast(`${meta.name} is now live.`);
      themeEditor();
    } catch (err) { fail(err); }
  }

  async function discardThemeDraft() {
    if (!confirm('Discard your saved draft? Your live store is not affected.')) return;
    try {
      ts = await api('DELETE', '/api/admin/themes/draft');
      edit = { id: ts.published.id, settings: JSON.parse(JSON.stringify(ts.published.settings || {})) }; editDirty = false;
      toast('Draft discarded.'); themeEditor();
    } catch (err) { fail(err); }
  }

  async function restoreTheme() {
    const prev = themeMeta(ts.previous.id), live = themeMeta(ts.published.id);
    if (!confirm(`Restore “${prev.name}”?\n\nIt replaces “${live.name}” on your live store right away. “${live.name}” is kept, so you can switch back.`)) return;
    try {
      ts = await api('POST', '/api/admin/themes/restore');
      toast(`${prev.name} is live again.`);
      if (edit) { edit = { id: ts.published.id, settings: JSON.parse(JSON.stringify(ts.published.settings || {})) }; editDirty = false; themeEditor(); } else themeGallery();
    } catch (err) { fail(err); }
  }

  // ---------- Home: how the store is doing, and what to do next ----------
  async function renderHome() {
    const panel = $('#adminPanel');
    panel.innerHTML = '<p class="cart-empty">Loading…</p>';
    let ov, setup;
    try { [ov, setup] = await Promise.all([api('GET', '/api/admin/overview'), api('GET', '/api/admin/setup')]); }
    catch (err) { panel.innerHTML = ''; return fail(err); }

    const o = ov.orders, p = ov.products;
    const pct = Math.round((setup.done / setup.steps.length) * 100);
    const statusChip = (ord) => ord.status === 'refund_needed' ? '<span class="hm-chip bad">Refund needed</span>' : (ord.fulfilled ? '<span class="hm-chip ok">Shipped</span>' : '<span class="hm-chip warn">To ship</span>');

    // things worth the owner's attention, most important first, each one click away from fixing it
    const todo = [];
    if (!ov.paymentsConnected) todo.push(['bad', 'Customers can’t pay you yet', 'Connect your Razorpay account so you can take orders.', 'settings', 'Connect payments']);
    if (o.refundNeeded) todo.push(['bad', `${o.refundNeeded} paid order${o.refundNeeded === 1 ? ' needs' : 's need'} a refund`, 'The item sold out after the customer paid. Refund them in Razorpay.', 'orders', 'See orders']);
    if (o.toShip) todo.push(['warn', `${o.toShip} order${o.toShip === 1 ? ' is' : 's are'} waiting to be shipped`, 'Pack them, then mark them shipped so the customer is emailed.', 'orders', 'Ship orders']);
    if (!p.total) todo.push(['warn', 'You have no products yet', 'Add your first product so there is something to sell.', 'products', 'Add a product']);
    if (p.outOfStock) todo.push(['warn', `${p.outOfStock} product${p.outOfStock === 1 ? ' is' : 's are'} sold out`, 'Customers see “sold out”. Update the stock when you have more.', 'inventory', 'Update stock']);
    p.low.forEach((x) => todo.push(['info', `${x.name}: only ${x.available} left`, 'Running low.', 'inventory', 'Update stock']));

    panel.innerHTML = `
      ${setup.complete ? '' : `
      <div class="admin-card hm-setup">
        <div class="hm-setup-head"><div><h2>Finish setting up your store</h2><p class="admin-muted">${setup.done} of ${setup.steps.length} steps done. Each step takes a minute or two.</p></div><strong class="hm-pct">${pct}%</strong></div>
        <div class="hm-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>
        ${setup.steps.map((st, i) => `
          <div class="hm-step ${st.done ? 'done' : ''}">
            <span class="hm-step-n">${st.done ? '✓' : i + 1}</span>
            <div class="hm-step-text"><strong>${esc(st.title)}</strong><p class="admin-muted">${esc(st.text)}</p></div>
            <button type="button" class="btn-small ${st.done ? 'btn-ghost' : ''}" data-go="${esc(st.tab)}">${st.done ? 'Review' : 'Do this'}</button>
          </div>`).join('')}
      </div>`}

      <div class="hm-stats">
        <button type="button" class="hm-stat" data-go="orders"><span class="hm-n ${o.toShip ? 'hot' : ''}">${o.toShip}</span><span class="hm-l">Orders to ship</span><span class="hm-s">${o.toShip ? 'Waiting for you' : 'All caught up'}</span></button>
        <button type="button" class="hm-stat" data-go="orders"><span class="hm-n">${rupees(o.week.sales)}</span><span class="hm-l">Sales in the last 7 days</span><span class="hm-s">${o.week.count} order${o.week.count === 1 ? '' : 's'}${o.day.count ? ` · ${o.day.count} today` : ''}</span></button>
        <button type="button" class="hm-stat" data-go="products"><span class="hm-n">${p.active}</span><span class="hm-l">Products on sale</span><span class="hm-s">${p.outOfStock ? `${p.outOfStock} sold out` : (p.total > p.active ? `${p.total - p.active} hidden` : 'All in stock')}</span></button>
        <button type="button" class="hm-stat" data-go="orders"><span class="hm-n">${ov.customers}</span><span class="hm-l">Customer accounts</span><span class="hm-s">${o.allPaid} paid order${o.allPaid === 1 ? '' : 's'} so far</span></button>
      </div>

      <div class="hm-cols">
        <div class="admin-card">
          <h2>Needs your attention</h2>
          ${todo.length ? todo.slice(0, 6).map(([kind, title, text, go, label]) => `
            <div class="hm-todo ${kind}">
              <span class="hm-dot" aria-hidden="true"></span>
              <div><strong>${esc(title)}</strong><p class="admin-muted">${esc(text)}</p></div>
              <button type="button" class="btn-small btn-ghost" data-go="${go}">${esc(label)}</button>
            </div>`).join('') : '<p class="hm-clear"><span>✓</span> Nothing needs your attention right now.</p>'}
        </div>
        <div class="admin-card">
          <h2>Latest orders</h2>
          ${ov.latestOrders.length ? `
            <div class="admin-table-wrap"><table class="admin-table hm-orders"><tbody>
              ${ov.latestOrders.map((x) => `<tr><td><strong>#${x.id}</strong></td><td>${esc(x.customer)}<br><span class="admin-muted">${x.items} item${x.items === 1 ? '' : 's'}${x.paidAt ? ' · ' + new Date(x.paidAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : ''}</span></td><td class="hm-amt">${rupees(x.total)}</td><td>${statusChip(x)}</td></tr>`).join('')}
            </tbody></table></div>
            <p style="margin-top:12px;"><button type="button" class="btn-link" data-go="orders">See all orders →</button></p>`
            : `<div class="hm-empty"><p><strong>No orders yet.</strong></p><p class="admin-muted">When someone buys, it shows up here. Share your store link to get your first order.</p></div>`}
        </div>
      </div>

      <div class="admin-card hm-actions">
        <h2>Quick actions</h2>
        <div class="hm-action-row">
          <button type="button" class="btn-small" data-go="products">Add a product</button>
          <button type="button" class="btn-small btn-ghost" data-go="products">Add sample products</button>
          <a class="btn-small btn-ghost" href="/index.html" target="_blank" rel="noopener">View your store ↗</a>
          <button type="button" class="btn-small btn-ghost" id="hmCopy">Copy store link</button>
          <button type="button" class="btn-small btn-ghost" data-go="themes">Change the look</button>
        </div>
      </div>`;

    panel.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.go; renderTab({ top: true }); }));
    $('#hmCopy').addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(ov.store.url); toast('Store link copied. Paste it anywhere to share.'); }
      catch (e) { window.prompt('Copy your store link:', ov.store.url); }
    });
  }

  // ---------- Danger zone: delete everything in the store ----------
  // The strongest confirmation in the admin. It shows what will go (live counts), offers a backup, and only
  // enables the red button once the exact store name and the admin's password are entered and the "I understand"
  // box is ticked. The server checks all of it again.
  async function wipeStoreDialog() {
    let pv;
    try { pv = await api('GET', '/api/admin/wipe-preview'); } catch (err) { return fail(err); }
    const c = pv.counts;
    const li = (n, one, many) => `<li><strong>${n}</strong> ${n === 1 ? one : many}</li>`;
    const overlay = document.createElement('div');
    overlay.className = 'admin-modal-overlay';
    overlay.innerHTML = `
      <div class="admin-modal wide" role="dialog" aria-modal="true" aria-labelledby="wzTitle">
        <h2 id="wzTitle">Delete everything in ${esc(pv.storeName)}?</h2>
        <p class="admin-muted">This <strong>cannot be undone</strong>. It permanently deletes:</p>
        <ul class="wipe-list">
          ${li(c.products, 'product', 'products')}${li(c.photos, 'product photo', 'product photos')}${li(c.categories, 'category', 'categories')}
          ${li(c.orders, 'order (with its payment record)', 'orders (with their payment records)')}
          <li>your homepage text and images, logo, accent colour, theme and delivery charges</li>
        </ul>
        ${c.unshippedOrders ? `<p class="wipe-warn"><strong>${c.unshippedOrders}</strong> paid order${c.unshippedOrders === 1 ? ' has' : 's have'} not been shipped yet.</p>` : ''}
        ${c.refundNeeded ? `<p class="wipe-warn"><strong>${c.refundNeeded}</strong> order${c.refundNeeded === 1 ? ' is' : 's are'} marked “refund needed”.</p>` : ''}
        <p class="admin-muted"><strong>What happens next:</strong> your store goes back to how it was when you first created it. It stops being the home page of the site, the setup starts again, you are signed out of this admin (your login is kept) and you are taken to the YouSellUp home page.</p>
        <p class="admin-muted">Kept: the store and its address, <strong>every login</strong> (yours and ${c.customers} customer account${c.customers === 1 ? '' : 's'}, so everyone can still log in; saved carts are emptied) and (unless you tick the box below) your payment, delivery and email connections. The homepage goes back to the starter wording.</p>
        ${pv.blocked ? `<p class="auth-error show">${esc(pv.blocked)}</p>` : ''}
        <p><a class="btn-small btn-ghost" href="/api/admin/export" download style="text-decoration:none;display:inline-block;">Download a backup first (JSON)</a>
           <span class="admin-muted"> Products, orders and customers. Photos are not included.</span></p>
        <label class="site-label" for="wzName">Type the store name <strong>${esc(pv.storeName)}</strong></label>
        <input type="text" id="wzName" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${esc(pv.storeName)}">
        <label class="site-label" for="wzPass" style="margin-top:12px;">Your admin password</label>
        <input type="password" id="wzPass" autocomplete="current-password">
        <label class="admin-check"><input type="checkbox" id="wzDisc"> Also disconnect my payment, delivery and email accounts</label>
        <label class="admin-check"><input type="checkbox" id="wzOk"> I understand this cannot be undone</label>
        <p class="auth-error" id="wzErr" role="alert"></p>
        <p class="wipe-need" id="wzHint" aria-live="polite"></p>
        <div class="admin-modal-actions">
          <button type="button" class="btn-small btn-ghost" id="wzCancel">Cancel</button>
          <button type="button" class="btn-small btn-danger" id="wzGo" disabled>Delete everything</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const name = overlay.querySelector('#wzName'), pass = overlay.querySelector('#wzPass'), ok = overlay.querySelector('#wzOk');
    const disc = overlay.querySelector('#wzDisc'), go = overlay.querySelector('#wzGo'), err = overlay.querySelector('#wzErr'), hint = overlay.querySelector('#wzHint');
    let working = false; // once deleting has started the dialog cannot be dismissed
    const close = () => { if (working) return; document.removeEventListener('keydown', onKey); overlay.remove(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    // The red button stays disabled until nothing is missing; this line says what is, so it never looks broken.
    const check = () => {
      const missing = [];
      if (pv.blocked) missing.push('wait until no customer payment is in progress');
      if (name.value.trim() !== pv.storeName) missing.push(`type the store name exactly (${pv.storeName})`);
      if (!pass.value) missing.push('enter your admin password');
      if (!ok.checked) missing.push('tick \u201cI understand\u201d');
      hint.textContent = missing.length ? 'To enable the red button: ' + missing.join('; ') + '.' : 'Ready. This is your last chance to cancel.';
      hint.classList.toggle('ready', !missing.length);
      go.disabled = missing.length > 0;
      err.classList.remove('show');
    };
    [name, pass, ok].forEach((el) => el.addEventListener('input', check));
    ok.addEventListener('change', check);
    overlay.querySelector('#wzCancel').addEventListener('click', close);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    go.addEventListener('click', async () => {
      if (go.disabled) return;
      go.disabled = true;
      working = true;
      [name, pass, ok, disc, overlay.querySelector('#wzCancel')].forEach((el) => { el.disabled = true; });
      go.textContent = 'Deleting\u2026';
      hint.textContent = 'Deleting everything. This takes a few seconds, please don\u2019t close this page.';
      hint.classList.remove('ready');
      try {
        const out = await api('POST', '/api/admin/wipe', { storeName: name.value.trim(), password: pass.value, understand: true, disconnect: disc.checked });
        // done: show it, give it a moment to sink in, then go to the YouSellUp home page (the server already signed us out)
        overlay.querySelector('.admin-modal').innerHTML = `
          <h2>Everything has been deleted</h2>
          <p class="admin-muted" style="font-size:.9rem;line-height:1.6;">Your store is back to a fresh start and you have been signed out of its admin. Your login is kept, so you can sign in again any time. Taking you to YouSellUp\u2026</p>
          <div class="wipe-spinner" role="status" aria-label="Redirecting"></div>`;
        await new Promise((r) => setTimeout(r, 3000));
        window.location.assign(out.redirect || '/');
      } catch (e) {
        working = false;
        [name, pass, ok, disc, overlay.querySelector('#wzCancel')].forEach((el) => { el.disabled = false; });
        go.textContent = 'Delete everything';
        pass.value = ''; check();
        err.textContent = e.message; err.classList.add('show');
        pass.focus();
      }
    });
    check();
    name.focus();
  }

  // ---------- Store settings ----------
  // Everything about how the store runs, in plain language. One card per topic: what it is for, whether it is set up,
  // where to find the values, its OWN Save button, and (for the outside services) a Test connection button.
  const STI = {
    store: 'M3 9l1-5h16l1 5M3 9v11h18V9M3 9h18M9 20v-6h6v6',
    pay: 'M2 5h20v14H2zM2 10h20M6 15h4',
    truck: ICONS.delivery,
    mail: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6',
    home: ICONS.home,
    danger: 'M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'
  };
  const stOpen = new Set(); // the "advanced" sections the owner opened, remembered when the page redraws

  async function renderSettings(opts = {}) {
    const panel = $('#adminPanel');
    const keepY = window.scrollY;
    if (!opts.quiet) panel.innerHTML = '<p class="cart-empty">Loading…</p>';
    let s;
    try { s = await api('GET', '/api/admin/settings'); } catch (err) { panel.innerHTML = ''; return fail(err); }
    const f = s.fields;

    const payOk = f.razorpay_key_id.set && f.razorpay_key_secret.set;
    const delOn = f.delhivery_token.set || s.usingPlatformDelhivery;
    const ownMail = f.smtp_user.set && f.smtp_pass.set && f.email_from.set;
    const mailOn = ownMail || s.usingPlatformEmail;

    const help = (t) => (t ? `<p class="st-help">${t}</p>` : '');
    // A text box. A secret that is already saved is shown as "Saved" with Replace / Remove, never as a blank box.
    const field = (key, label, o = {}) => {
      const d = f[key];
      const lab = `${esc(label)}${o.optional ? ' <em>(optional)</em>' : ''}`;
      if (d.secret && d.set) {
        return `<div class="st-field" data-field="${key}"><span class="st-label">${lab}</span>
          <div class="st-saved"><span class="st-dots" aria-hidden="true">••••••••••••</span><span class="st-ok">✓ Saved</span>
            <button type="button" class="btn-link" data-replace="${key}">Replace</button><button type="button" class="btn-link st-remove" data-remove="${key}">Remove</button></div>
          <input class="st-input" type="password" data-cfg="${key}" autocomplete="new-password" maxlength="200" placeholder="Paste the new value here" aria-label="${esc(label)}" hidden>${help(o.help)}</div>`;
      }
      return `<div class="st-field" data-field="${key}"><label class="st-label" for="cfg_${key}">${lab}</label>
        <input class="st-input" id="cfg_${key}" type="${d.secret ? 'password' : 'text'}" data-cfg="${key}" autocomplete="${d.secret ? 'new-password' : 'off'}" maxlength="200" placeholder="${esc(o.placeholder || '')}" value="${d.secret ? '' : esc(d.value || '')}">${help(o.help)}</div>`;
    };
    const copy = (id, value) => `<div class="st-copy"><input class="st-input" id="${id}" type="text" readonly value="${esc(value)}" onfocus="this.select()"><button type="button" class="btn-small btn-ghost" data-copy="${id}">Copy</button></div>`;
    const badge = (kind, text) => `<span class="st-badge ${kind}">${text}</span>`;
    const details = (key, summary, inner) => `<details class="st-details" data-key="${key}" ${stOpen.has(key) ? 'open' : ''}><summary>${summary}</summary><div class="st-details-body">${inner}</div></details>`;
    const card = (id, icon, title, sub, badgeHtml, body, foot) => `
      <section class="st-card" id="st-${id}" data-card="${id}">
        <div class="st-head"><span class="st-icon">${svg(STI[icon])}</span><div class="st-title"><h2>${title}</h2><p>${sub}</p></div>${badgeHtml}</div>
        <div class="st-body">${body}</div>
        ${foot ? `<div class="st-foot">${foot}<span class="st-msg" role="status" aria-live="polite"></span></div>` : ''}
      </section>`;
    const chip = (id, kind, label, text) => `<a class="st-chip ${kind}" href="#st-${id}" data-jump="${id}"><span class="st-dot"></span><span><strong>${label}</strong><small>${text}</small></span></a>`;

    panel.innerHTML = `
      <div class="st-strip" role="navigation" aria-label="Jump to a section">
        ${chip('payments', payOk ? 'ok' : 'bad', 'Payments', payOk ? 'Connected' : 'Not connected')}
        ${chip('delivery', delOn ? 'ok' : 'opt', 'PIN-code check', delOn ? 'On' : 'Off (optional)')}
        ${chip('email', mailOn ? 'ok' : 'opt', 'Order emails', ownMail ? 'Your own account' : (mailOn ? 'Sent for you' : 'Off'))}
        ${chip('store', 'ok', 'Store address', s.store.customDomain ? 'Your own domain' : 'Free address')}
        ${chip('homepage', s.homePage.isHome ? 'ok' : 'opt', 'Home page', s.homePage.isHome ? 'This store' : 'Not this store')}
      </div>

      ${card('store', 'store', 'Your store', 'The name customers see, and the address they use to find you.', badge(s.store.customDomain ? 'ok' : 'opt', s.store.customDomain ? 'Own domain' : 'Free address'),
        `<div class="st-field"><label class="st-label" for="st_name">Store name</label>
          <input class="st-input" id="st_name" type="text" data-name maxlength="60" value="${esc(s.store.name)}">${help('Shown in the header, in emails to your customers and on receipts.')}</div>
         <div class="st-field"><span class="st-label">Your store address</span>${copy('st_url', s.store.url)}${help('Share this link with your customers. It always works.')}</div>
         <div class="st-field"><label class="st-label" for="st_domain">Your own domain <em>(optional)</em></label>
          <input class="st-input" id="st_domain" type="text" data-domain maxlength="253" placeholder="shop.yourdomain.com" value="${esc(s.store.customDomain)}">
          ${help('Use a web address you own instead of the free one.')}
          ${details('domain', 'How do I use my own domain?', `<ol>
            <li>Buy a domain from any domain seller (for example GoDaddy or Namecheap).</li>
            <li>In that seller’s DNS settings, add a <strong>CNAME</strong> record that points your shop name (for example <code>shop</code>) to this platform.</li>
            <li>Add the domain to the hosting project, then type it above and press Save.</li></ol>
            <p>If you get stuck, your domain seller’s support can add the DNS record for you in a few minutes.</p>`)}</div>`,
        '<button type="button" class="btn-small" data-save="store">Save store details</button>')}

      ${card('payments', 'pay', 'Payments', 'Customers pay by card, UPI or netbanking, straight into <strong>your own</strong> Razorpay account.',
        payOk ? badge('ok', '✓ Connected') : badge('bad', 'Not connected · needed to take orders'),
        `${payOk ? '' : '<p class="st-callout">Until you add your Razorpay keys, your store can’t take orders. It only takes a minute.</p>'}
         ${field('razorpay_key_id', 'Key ID', { placeholder: 'rzp_live_…', help: 'Starts with <code>rzp_live_</code> for real payments or <code>rzp_test_</code> for practice.' })}
         ${field('razorpay_key_secret', 'Key secret', { help: 'Razorpay shows this only once, when you create the key. It is stored encrypted and never shown again.' })}
         ${details('keys', 'Where do I find my keys?', `<ol>
            <li>Log in at <a href="https://dashboard.razorpay.com/app/keys" target="_blank" rel="noopener">dashboard.razorpay.com → Account &amp; Settings → API keys</a>.</li>
            <li>Press <strong>Generate Key</strong>. Use <strong>Live</strong> mode for real customers (or <strong>Test</strong> mode to practise).</li>
            <li>Copy the <strong>Key ID</strong> and the <strong>Key secret</strong> into the boxes above, then press Save.</li>
            <li>Press <strong>Test connection</strong> to check Razorpay accepts them.</li></ol>`)}
         <div class="st-subhead">Confirm payments automatically <em>(recommended)</em></div>
         ${help('If a customer pays and then closes the page, this still confirms their order. Set it up once in Razorpay → Settings → Webhooks.')}
         <div class="st-field"><span class="st-label">Webhook address to give Razorpay</span>${copy('st_hook', s.webhookUrl)}${help('Choose the events <em>payment.captured</em> and <em>order.paid</em>.')}</div>
         ${field('razorpay_webhook_secret', 'Webhook secret', { optional: true, help: 'The secret you chose for that webhook in Razorpay.' })}`,
        `<button type="button" class="btn-small" data-save="payments">Save payment details</button><button type="button" class="btn-small btn-ghost" data-test="razorpay">Test connection</button>`)}

      ${card('delivery', 'truck', 'Delivery', 'Check that a customer’s PIN code can be delivered to, and choose what delivery costs.',
        delOn ? badge('ok', s.usingPlatformDelhivery ? '✓ On (shared account)' : '✓ PIN-code check on') : badge('opt', 'Optional · off'),
        `<p class="st-help" style="margin-top:0;">With a Delhivery account connected, checkout confirms the customer’s PIN code is deliverable and picks the right delivery charge for their state. Without one, every PIN code is accepted and the standard charge applies. Either way works.</p>
         ${field('delhivery_token', 'Delhivery API token', { optional: true, help: s.usingPlatformDelhivery ? 'You are currently using the platform’s shared Delhivery account. Add your own token to use yours instead.' : 'Your Delhivery account manager can give you this token.' })}
         <p style="margin-top:16px;"><button type="button" class="btn-small btn-ghost" data-go-tab="delivery">Set delivery charges →</button> <span class="st-help" style="display:inline;">What customers pay for delivery.</span></p>`,
        `<button type="button" class="btn-small" data-save="delivery">Save</button><button type="button" class="btn-small btn-ghost" data-test="delhivery">Test connection</button>`)}

      ${card('email', 'mail', 'Order emails', 'Customers get a confirmation when they order, and an email with tracking details when you ship.',
        ownMail ? badge('ok', '✓ Your own email account') : (mailOn ? badge('opt', 'Sent for you') : badge('warn', 'Off · no emails are sent')),
        `<p class="st-help" style="margin-top:0;">${ownMail ? 'Emails are sent from your own email account.' : (mailOn ? 'Emails are sent for you from our shared address, with your store name as the sender. Nothing to set up.' : 'No email service is set up yet, so customers will not get emails. Connect an email account below.')}</p>
         ${details('smtp', 'Use my own email account (advanced)', `
           <p class="st-help" style="margin-top:0;">Emails then come from your own address, for example <em>orders@yourshop.com</em>. A free Brevo account works well: in Brevo go to <strong>SMTP &amp; API → SMTP</strong> to find these details.</p>
           ${field('smtp_host', 'Email server (SMTP host)', { placeholder: 'smtp-relay.brevo.com' })}
           ${field('smtp_port', 'Port', { placeholder: '587', help: 'Usually 587.' })}
           ${field('smtp_user', 'Login', { help: 'Often your email address or an SMTP login from your email provider.' })}
           ${field('smtp_pass', 'Password')}
           ${field('email_from', 'Send emails from', { placeholder: 'Your Store <orders@yourshop.com>', help: 'The name and address customers see. The address must be one your email provider has verified.' })}`)}`,
        `<button type="button" class="btn-small" data-save="email">Save email settings</button><button type="button" class="btn-small btn-ghost" data-test="smtp">Test connection</button>`)}

      ${card('homepage', 'home', 'Home page of this site', 'Which store visitors see when they open the website’s main address.',
        s.homePage.isHome ? badge('ok', '✓ This store') : (s.homePage.taken ? badge('opt', 'Another store') : badge('opt', 'Not set')),
        s.homePage.isHome
          ? `<p class="st-help" style="margin-top:0;">This store is what visitors see at <strong>${esc(s.homePage.url)}</strong>.</p>`
          : (s.homePage.taken
            ? '<p class="st-help" style="margin-top:0;">Another store is the home page of this site, and only one store can be. This store is available at its own address. Its owner can release the home page in their settings.</p>'
            : `<p class="st-help" style="margin-top:0;">The main address (<strong>${esc(s.homePage.url)}</strong>) currently shows the YouSellUp platform. Make this store the home page and visitors will see your store there instead.</p>`),
        s.homePage.isHome ? '<button type="button" class="btn-small btn-ghost" id="homeOff">Stop using this store as the home page</button>'
          : (s.homePage.taken ? '' : '<button type="button" class="btn-small" id="homeOn">Use this store as the home page</button>'))}

      <details class="st-danger" data-key="danger" ${stOpen.has('danger') ? 'open' : ''}>
        <summary>${svg(STI.danger)}<span>Danger zone</span></summary>
        <div class="st-danger-body">
          <p>To change only how your store <em>looks</em>, use <strong>Themes → Reset to original look</strong>.</p>
          <p>The button below deletes your products, photos, categories, orders and homepage content, and starts the store again from empty. Everyone’s logins are kept. It asks for a backup, your store’s name and your password first.</p>
          <button type="button" class="btn-small btn-danger" id="dzWipe">Delete everything in my store…</button>
        </div>
      </details>`;

    // ---- behaviour ----
    const cardOf = (el) => el.closest('.st-card');
    const say = (card, kind, text) => { const m = card.querySelector('.st-msg'); m.className = 'st-msg ' + kind; m.textContent = text; };
    panel.querySelectorAll('details[data-key]').forEach((d) => d.addEventListener('toggle', () => { if (d.open) stOpen.add(d.dataset.key); else stOpen.delete(d.dataset.key); }));
    panel.querySelectorAll('[data-jump]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); document.getElementById('st-' + a.dataset.jump).scrollIntoView({ behavior: 'smooth', block: 'start' }); }));
    panel.querySelectorAll('[data-go-tab]').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.goTab; renderTab({ top: true }); }));
    panel.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', async () => {
      const input = document.getElementById(b.dataset.copy);
      try { await navigator.clipboard.writeText(input.value); } catch (e) { input.select(); document.execCommand('copy'); }
      b.textContent = 'Copied ✓'; setTimeout(() => { b.textContent = 'Copy'; }, 1800);
    }));
    panel.querySelectorAll('[data-replace]').forEach((b) => b.addEventListener('click', () => {
      const fld = b.closest('.st-field'); fld.querySelector('.st-saved').hidden = true;
      const input = fld.querySelector('[data-cfg]'); input.hidden = false; input.focus();
    }));
    panel.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
      const fld = b.closest('.st-field'); fld.dataset.removing = '1';
      fld.querySelector('.st-saved').innerHTML = '<span class="st-removing">This will be removed when you press Save.</span> <button type="button" class="btn-link" data-undo>Undo</button>';
      fld.querySelector('[data-undo]').addEventListener('click', () => { delete fld.dataset.removing; renderSettings({ quiet: true }); });
    }));

    // Each card saves only its own fields.
    panel.querySelectorAll('[data-save]').forEach((btn) => btn.addEventListener('click', async () => {
      const c = cardOf(btn);
      const body = { config: {}, clear: [] };
      const name = c.querySelector('[data-name]'), domain = c.querySelector('[data-domain]');
      if (name) body.name = name.value;
      if (domain) body.customDomain = domain.value;
      c.querySelectorAll('[data-cfg]').forEach((i) => { if (!i.hidden && i.value.trim() !== '') body.config[i.dataset.cfg] = i.value.trim(); });
      c.querySelectorAll('.st-field[data-removing]').forEach((fl) => body.clear.push(fl.dataset.field));
      btn.disabled = true; say(c, '', 'Saving…');
      try {
        await api('PUT', '/api/admin/settings', body);
        toast('Saved.');
        await renderSettings({ quiet: true });
        const again = document.getElementById('st-' + c.dataset.card);
        if (again) say(again, 'ok', '✓ Saved');
        window.scrollTo(0, keepY);
      } catch (err) { btn.disabled = false; say(c, 'bad', err.message); }
    }));

    // Test connection: ask the server to try what is SAVED, so unsaved typing is flagged rather than silently ignored.
    panel.querySelectorAll('[data-test]').forEach((btn) => btn.addEventListener('click', async () => {
      const c = cardOf(btn);
      const unsaved = [...c.querySelectorAll('[data-cfg]')].some((i) => !i.hidden && i.value.trim() !== '') || c.querySelector('.st-field[data-removing]');
      if (unsaved) return say(c, 'warn', 'You have changes that are not saved yet. Press Save first, then test.');
      btn.disabled = true; say(c, '', 'Testing…');
      try {
        const r = await api('POST', '/api/admin/settings/test', { service: btn.dataset.test });
        say(c, r.ok ? 'ok' : 'bad', (r.ok ? '✓ ' : '✗ ') + r.message);
      } catch (err) { say(c, 'bad', err.message); }
      btn.disabled = false;
    }));

    for (const [id, use] of [['#homeOn', true], ['#homeOff', false]]) {
      const b = $(id);
      if (b) b.addEventListener('click', async () => {
        try {
          await api('POST', '/api/admin/home-page', { use });
          toast(use ? 'This store is now the home page of the site.' : 'The home page of the site is the platform again.');
          renderSettings({ quiet: true });
        } catch (err) { fail(err); }
      });
    }
    $('#dzWipe').addEventListener('click', wipeStoreDialog);
    if (opts.quiet) window.scrollTo(0, keepY);
  }

  // ---------- Store Design: what the homepage is made of, and in what order ----------
  // The banner, how categories look and where they go, where "About us" goes, and which sections show. These are saved
  // straight to the live theme (not the theme draft), so Save applies at once. A live preview sits beside the cards.
  async function renderDesign() {
    const panel = $('#adminPanel');
    panel.innerHTML = '<p class="cart-empty">Loading…</p>';
    let layout;
    try { layout = await api('GET', '/api/admin/layout'); } catch (err) { panel.innerHTML = ''; return fail(err); }
    const defaults = layout.theme.defaults || {};
    const KEYS = ['hero', 'hero_dim', 'slideshow', 'hero_text', 'hero_link', 'show_categories', 'cat_format', 'cat_place', 'story_pos', 'show_shop_heading', 'show_story', 'show_contact', 'grid', 'grid_mobile'];
    const lay = { ...(layout.theme.settings || {}) };
    // older stores used hero "categories", tiles and order: show them as the new choices (they are replaced when saved)
    if (lay.hero === 'categories') { lay.hero = 'hidden'; if (!lay.cat_format) { lay.cat_format = 'tiles'; lay.cat_place = lay.cat_place || 'top'; } }
    if (lay.tiles === 'yes' && !lay.cat_format) { lay.cat_format = 'tiles'; lay.cat_place = lay.cat_place || 'top'; }
    if (lay.order === 'shop_first' && !lay.story_pos) lay.story_pos = 'below';
    delete lay.tiles; delete lay.order;

    const get = {
      hero: () => lay.hero || defaults.hero || 'full', cat_format: () => lay.cat_format || 'chips', cat_place: () => lay.cat_place || 'shop',
      story_pos: () => lay.story_pos || 'above', hero_dim: () => lay.hero_dim || '',
      grid: () => lay.grid || defaults.grid || '4', grid_mobile: () => lay.grid_mobile || '2'
    };
    const on = (k) => lay[k] !== false;
    const opt = (group, v, title, desc, pic) => `<button type="button" class="lay-opt" role="radio" data-lay="${group}" data-v="${v}"><span class="lay-pic lp-${group}-${v}">${pic}</span><b>${title}</b><small>${desc}</small></button>`;
    const flag = (k, text) => `<label class="admin-check"><input type="checkbox" data-flag="${k}"> ${text}</label>`;
    const row = (n) => `<span class="lp-row">${'<i></i>'.repeat(n)}</span>`;

    panel.innerHTML = `<div class="site-split" id="designSplit"><div class="site-edit">
      <div class="hc-top">
        <p class="admin-muted">Choose how your homepage is put together. The preview shows each change as you click; <strong>Save</strong> makes it live.</p>
        <button type="button" class="btn-small site-peek" id="designPeek">Show preview</button>
        <a class="btn-small btn-ghost" href="/index.html" target="_blank" rel="noopener">See my store ↗</a>
      </div>

      <section class="st-card hc-card"><div class="st-head"><span class="st-icon hc-num">1</span><div class="st-title"><h2>Banner</h2><p>The big picture at the top. Keep it, make it shorter, or remove it so products (or categories) show first. Banner pictures are added under Homepage content.</p></div></div>
        <div class="st-body">
          <div class="lay-opts" role="radiogroup" aria-label="Banner">
            ${opt('hero', 'full', 'Big banner', 'Your banner pictures, full height.', '<i class="lp-ban"></i>' + row(3))}
            ${opt('hero', 'compact', 'Short banner', 'A slimmer banner so products show sooner.', '<i class="lp-ban sm"></i>' + row(3))}
            ${opt('hero', 'hidden', 'No banner', 'Removed. The page starts with your categories or products.', row(3) + row(3))}
          </div>
          <div id="bannerExtras">
            <h3 class="theme-h4">Banner options</h3>
            <div class="site-field"><label class="site-label" for="dsDim">Darkness over the pictures</label>
              <select id="dsDim"><option value="">Theme default</option><option value="none">None (show the picture as it is)</option><option value="light">Light</option><option value="medium">Medium</option><option value="strong">Strong</option></select></div>
            <div class="lay-checks">${flag('slideshow', 'Fade between banner pictures')}${flag('hero_text', 'Show the headline and button on the banner')}</div>
            <div class="site-field"><label class="site-label" for="dsLink">Where a click on the banner goes (optional)</label>
              <input type="text" id="dsLink" maxlength="200" placeholder="e.g. /?category=skincare or https://…"></div>
          </div>
        </div></section>

      <section class="st-card hc-card"><div class="st-head"><span class="st-icon hc-num">2</span><div class="st-title"><h2>Categories</h2><p>Let customers browse by category. Choose how they look and where on the page they go.</p></div></div>
        <div class="st-body">
          <div class="lay-checks">${flag('show_categories', 'Show categories on my homepage')}</div>
          <div id="catOptions">
            <h3 class="theme-h4">How they look</h3>
            <div class="lay-opts" role="radiogroup" aria-label="Category format">
              ${opt('cat_format', 'chips', 'Buttons', 'Small buttons in a row: All, Skincare, Makeup…', '<span class="lp-chips"><i></i><i></i><i></i><i></i></span>' + row(3))}
              ${opt('cat_format', 'tiles', 'Picture tiles', 'A big picture for each category.', row(2).replace(/<i><\/i>/g, '<i class="t"></i>') + row(3))}
              ${opt('cat_format', 'circles', 'Round pictures', 'Round photos in a row you can swipe.', '<span class="lp-circles"><i></i><i></i><i></i><i></i></span>' + row(3))}
              ${opt('cat_format', 'dropdown', 'Dropdown list', 'One tidy menu. Good when you have many categories.', '<span class="lp-select"><i></i><b></b></span>' + row(3))}
            </div>
            <h3 class="theme-h4">Where they go</h3>
            <div class="lay-opts" role="radiogroup" aria-label="Category placement">
              ${opt('cat_place', 'top', 'Below the banner', 'First thing visitors see after the banner.', '<i class="lp-ban sm"></i><i class="lp-hl"></i>' + row(3))}
              ${opt('cat_place', 'shop', 'Above the products', 'Right over the product grid (the usual place).', '<i class="lp-ban sm"></i><i class="lp-hl"></i>' + row(3))}
              ${opt('cat_place', 'bottom', 'Below the products', 'After all your products.', '<i class="lp-ban sm"></i>' + row(3) + '<i class="lp-hl"></i>')}
            </div>
          </div>
        </div></section>

      <section class="st-card hc-card"><div class="st-head"><span class="st-icon hc-num">3</span><div class="st-title"><h2>Products per row</h2><p>How many products sit side by side in your shop. Phones usually look best with 2.</p></div></div>
        <div class="st-body">
          <h3 class="theme-h4">On phones</h3>
          <div class="lay-opts" role="radiogroup" aria-label="Products per row on phones">
            ${[1, 2, 3, 4].map((n) => opt('grid_mobile', String(n), n + (n === 1 ? ' product' : ' products'), n === 2 ? 'Side by side (the usual choice).' : n === 1 ? 'One big product at a time.' : n === 3 ? 'Smaller cards, more at a glance.' : 'Very small cards.', row(n))).join('')}
          </div>
          <h3 class="theme-h4">On computers</h3>
          <div class="lay-opts" role="radiogroup" aria-label="Products per row on computers">
            ${[1, 2, 3, 4].map((n) => opt('grid', String(n), n + (n === 1 ? ' product' : ' products'), n === 4 ? 'The usual choice.' : n === 1 ? 'One big product per row.' : 'Per row.', row(n))).join('')}
          </div>
        </div></section>

      <section class="st-card hc-card"><div class="st-head"><span class="st-icon hc-num">4</span><div class="st-title"><h2>Sections</h2><p>Where “About us” goes, and which parts of the page show.</p></div></div>
        <div class="st-body">
          <h3 class="theme-h4">Where “About us” goes</h3>
          <div class="lay-opts" role="radiogroup" aria-label="About us placement">
            ${opt('story_pos', 'top', 'Right under the banner', 'The first thing after the banner.', '<i class="lp-ban sm"></i><i class="lp-hl"></i>' + row(3))}
            ${opt('story_pos', 'above', 'Above the products', 'Visitors read about you first.', '<i class="lp-ban sm"></i><i class="lp-hl"></i>' + row(3))}
            ${opt('story_pos', 'below', 'Below the products', 'Products first, your story after.', '<i class="lp-ban sm"></i>' + row(3) + '<i class="lp-hl"></i>')}
            ${opt('story_pos', 'end', 'At the very end', 'After the contact section, at the bottom.', '<i class="lp-ban sm"></i>' + row(3) + '<i class="lp-bar"></i><i class="lp-hl"></i>')}
          </div>
          <h3 class="theme-h4">Show or hide</h3>
          <div class="lay-checks">${flag('show_story', 'The “About us” section')}${flag('show_shop_heading', 'The “Our products” heading')}${flag('show_contact', 'The contact section')}</div>
        </div></section>

      <div class="admin-card design-save"><button type="button" class="btn-small" id="designSave">Save store design</button><span class="st-msg" id="designMsg" role="status" aria-live="polite"></span></div>
      </div>
      <aside class="theme-preview site-preview" aria-label="Preview of your store">
        <div class="theme-preview-bar"><strong>Preview</strong>
          <div class="theme-devices" role="group" aria-label="Preview size">
            <button type="button" class="${previewDevice === 'desktop' ? 'active' : ''}" data-device="desktop">Desktop</button>
            <button type="button" class="${previewDevice === 'mobile' ? 'active' : ''}" data-device="mobile">Phone</button>
          </div></div>
        <div class="theme-frame-wrap ${previewDevice}"><iframe id="thFrame" name="ys-preview" src="/index.html" title="Store preview"></iframe></div>
        <p class="admin-muted">Your real store. Changes show here as you click; they are only live once you press Save.</p>
      </aside></div>`;

    const frame = $('#thFrame');
    const push = () => { if (frame && frame.contentWindow) frame.contentWindow.postMessage({ type: 'ys-theme', theme: { ...layout.theme, settings: { ...lay } } }, location.origin); };
    const paint = () => {
      panel.querySelectorAll('[data-lay]').forEach((b) => b.setAttribute('aria-checked', String(get[b.dataset.lay]() === b.dataset.v)));
      panel.querySelectorAll('[data-flag]').forEach((c) => { c.checked = on(c.dataset.flag); });
      $('#dsDim').value = get.hero_dim();
      $('#dsLink').value = lay.hero_link || '';
      $('#bannerExtras').hidden = get.hero() === 'hidden';
      $('#catOptions').hidden = !on('show_categories');
    };
    paint();
    frame.addEventListener('load', () => { setTimeout(push, 400); setTimeout(push, 1300); });
    fitFrame();
    if (!window.ffThemeResize) { window.ffThemeResize = true; window.addEventListener('resize', () => fitFrame()); }

    panel.querySelectorAll('[data-lay]').forEach((b) => b.addEventListener('click', () => { lay[b.dataset.lay] = b.dataset.v; paint(); push(); }));
    panel.querySelectorAll('[data-flag]').forEach((c) => c.addEventListener('change', () => { if (c.checked) delete lay[c.dataset.flag]; else lay[c.dataset.flag] = false; paint(); push(); }));
    $('#dsDim').addEventListener('change', (e) => { if (e.target.value) lay.hero_dim = e.target.value; else delete lay.hero_dim; push(); });
    $('#dsLink').addEventListener('input', (e) => { const v = e.target.value.trim(); if (v) lay.hero_link = v; else delete lay.hero_link; push(); });
    panel.querySelectorAll('[data-device]').forEach((b) => b.addEventListener('click', () => {
      previewDevice = b.dataset.device;
      panel.querySelectorAll('[data-device]').forEach((x) => x.classList.toggle('active', x === b));
      panel.querySelector('.theme-frame-wrap').className = 'theme-frame-wrap ' + previewDevice;
      fitFrame();
    }));
    $('#designPeek').addEventListener('click', () => {
      const shown = $('#designSplit').classList.toggle('show-preview');
      $('#designPeek').textContent = shown ? 'Hide preview' : 'Show preview';
      if (shown) { fitFrame(); push(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    });
    $('#designSave').addEventListener('click', async () => {
      const b = $('#designSave'), msg = $('#designMsg');
      b.disabled = true; msg.className = 'st-msg'; msg.textContent = 'Saving…';
      const settings = { tiles: null, order: null };
      KEYS.forEach((k) => { settings[k] = k in lay ? lay[k] : null; });
      try {
        const out = await api('PUT', '/api/admin/layout', { settings });
        layout = out;
        msg.className = 'st-msg ok'; msg.textContent = '✓ Saved. Your store now looks like this.';
        toast('Store design saved.');
      } catch (err) { msg.className = 'st-msg bad'; msg.textContent = err.message; }
      b.disabled = false;
    });
  }

  // ---------- Homepage content: the words and pictures on the homepage ----------
  // One card per part of the homepage. Every text box shows what the page says now (or will say, if nothing is saved),
  // so people edit rather than stare at an empty box. Each card has its own Save; pictures save as soon as they are uploaded.
  const COLOR_PRESETS = ['#7d5fbf', '#e11d48', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#111111'];

  async function renderSite() {
    const panel = $('#adminPanel');
    const keepY = window.scrollY;
    panel.innerHTML = '<p class="cart-empty">Loading…</p>';
    let data;
    try { data = await api('GET', '/api/admin/site-content'); } catch (err) { panel.innerHTML = ''; return fail(err); }
    const fillStore = (t) => String(t || '').replace('{store}', data.storeName);
    const byGroup = (g) => data.fields.filter((f) => f.group === g.name);
    const help = (t) => (t ? `<p class="st-help">${esc(t)}</p>` : '');

    const imageField = (f) => {
      const url = data.images[f.key];
      return `<div class="hc-image" data-key="${f.key}">
        <div class="hc-thumb ${f.key === 'logo_image' ? 'logo' : ''}">${url ? `<img src="${esc(url)}" alt="${esc(f.label)}">` : '<span>No picture yet.<br>Your theme’s own design is shown.</span>'}</div>
        <div class="hc-image-info"><strong>${esc(f.label)}</strong>${help(f.help)}
          <div class="hc-image-actions">
            <label class="btn-small admin-upload">${url ? 'Replace picture' : 'Upload a picture'}<input type="file" accept="image/jpeg,image/png,image/webp" data-site-upload hidden></label>
            ${url ? '<button type="button" class="btn-small btn-ghost" data-site-reset>Remove</button>' : ''}
          </div></div></div>`;
    };
    const colorField = (f) => {
      const v = data.texts[f.key] || '';
      return `<div class="st-field hc-color" data-colorfield>
        <span class="st-label">${esc(f.label)}</span>
        <div class="hc-color-row">
          <input type="color" class="hc-picker" value="${esc(v || '#7d5fbf')}" aria-label="Pick a colour">
          <input type="hidden" data-site-text="${f.key}" value="${esc(v)}">
          <span class="hc-color-state">${v ? esc(v) : 'Using your theme’s colour'}</span>
          <button type="button" class="btn-link" data-color-reset ${v ? '' : 'hidden'}>Use my theme’s colour</button>
        </div>
        <div class="hc-swatches" role="group" aria-label="Suggested colours">${COLOR_PRESETS.map((c) => `<button type="button" class="hc-swatch ${c === v ? 'on' : ''}" data-swatch="${c}" style="background:${c}" aria-label="Use ${c}" title="${c}"></button>`).join('')}</div>
        ${help(f.help)}</div>`;
    };
    const textField = (f) => {
      const v = data.texts[f.key] || '';
      const def = fillStore(f.default);
      const input = f.type === 'textarea'
        ? `<textarea class="st-input" id="hc_${f.key}" data-site-text="${f.key}" rows="3" maxlength="${f.max}" placeholder="${esc(def)}">${esc(v)}</textarea>`
        : `<input class="st-input" id="hc_${f.key}" type="text" data-site-text="${f.key}" maxlength="${f.max}" placeholder="${esc(def)}" value="${esc(v)}">`;
      return `<div class="st-field"><label class="st-label" for="hc_${f.key}">${esc(f.label)}</label>${input}
        <div class="hc-under">${help(f.help)}<span class="hc-count" data-count-for="hc_${f.key}" data-max="${f.max}"></span></div>
        ${def ? `<p class="hc-default">If left empty, visitors see: <em>${esc(def)}</em></p>` : ''}</div>`;
    };
    const field = (f) => (f.type === 'image' ? imageField(f) : (f.key === 'brand_color' ? colorField(f) : textField(f)));

    panel.innerHTML = `<div class="site-split" id="siteSplit"><div class="site-edit">
      <div class="hc-top">
        <p class="admin-muted">Changes appear on your store straight away (visitors may need to refresh). Leave a text box empty to use the standard wording shown under it.</p>
        <button type="button" class="btn-small site-peek" id="sitePeek">Show preview</button>
        <a class="btn-small btn-ghost" href="/index.html" target="_blank" rel="noopener">See my store ↗</a>
      </div>
      ${data.groups.map((g, i) => {
        const fields = byGroup(g);
        const hasText = fields.some((f) => f.type !== 'image');
        return `<section class="st-card hc-card" data-card="${esc(g.name)}">
          <div class="st-head"><span class="st-icon hc-num">${i + 1}</span><div class="st-title"><h2>${esc(g.name)}</h2><p>${esc(g.text)}</p></div></div>
          <div class="st-body">${fields.map(field).join('')}</div>
          ${hasText ? `<div class="st-foot"><button type="button" class="btn-small" data-save-card>Save ${esc(g.name.toLowerCase())}</button><span class="st-msg" role="status" aria-live="polite"></span></div>` : ''}
        </section>`;
      }).join('')}
      </div>
      <aside class="theme-preview site-preview" aria-label="Preview of your store">
        <div class="theme-preview-bar">
          <strong>Preview</strong>
          <div class="theme-devices" role="group" aria-label="Preview size">
            <button type="button" class="${previewDevice === 'desktop' ? 'active' : ''}" data-device="desktop">Desktop</button>
            <button type="button" class="${previewDevice === 'mobile' ? 'active' : ''}" data-device="mobile">Phone</button>
          </div>
        </div>
        <div class="theme-frame-wrap ${previewDevice}"><iframe id="thFrame" name="ys-preview" src="/index.html" title="Store preview"></iframe></div>
        <p class="admin-muted">Your real store. Text updates here as you type; it is only live once you press Save.</p>
      </aside></div>`;

    // live preview: pictures are saved when uploaded (the frame reloads); text is sent to the frame as it is typed
    const frame = $('#thFrame');
    const pushContent = () => {
      if (!frame || !frame.contentWindow) return;
      const texts = {};
      panel.querySelectorAll('[data-site-text]').forEach((el) => {
        const f = data.fields.find((x) => x.key === el.dataset.siteText);
        if (f && f.type !== 'image' && f.key !== 'brand_color') texts[f.key] = el.value.trim() || fillStore(f.default);
      });
      frame.contentWindow.postMessage({ type: 'ys-content', texts }, location.origin);
    };
    frame.addEventListener('load', () => { setTimeout(pushContent, 300); setTimeout(pushContent, 1200); });
    fitFrame();
    if (!window.ffThemeResize) { window.ffThemeResize = true; window.addEventListener('resize', () => fitFrame()); }
    panel.querySelectorAll('[data-device]').forEach((b) => b.addEventListener('click', () => {
      previewDevice = b.dataset.device;
      panel.querySelectorAll('[data-device]').forEach((x) => x.classList.toggle('active', x === b));
      panel.querySelector('.theme-frame-wrap').className = 'theme-frame-wrap ' + previewDevice;
      fitFrame();
    }));
    $('#sitePeek').addEventListener('click', () => {
      const on = $('#siteSplit').classList.toggle('show-preview');
      $('#sitePeek').textContent = on ? 'Hide preview' : 'Show preview';
      if (on) { fitFrame(); pushContent(); window.scrollTo({ top: 0, behavior: 'smooth' }); }
    });
    let pushTimer;
    panel.addEventListener('input', (e) => { if (e.target.matches('[data-site-text]')) { clearTimeout(pushTimer); pushTimer = setTimeout(pushContent, 250); } });

    // live "42 / 80" counters
    const count = (el) => { const c = panel.querySelector(`[data-count-for="${el.id}"]`); if (c) c.textContent = `${el.value.length} / ${c.dataset.max}`; };
    panel.querySelectorAll('.st-input[data-site-text]').forEach((el) => { count(el); el.addEventListener('input', () => count(el)); });

    // accent colour: picker, swatches, reset
    panel.querySelectorAll('[data-colorfield]').forEach((box) => {
      const hidden = box.querySelector('[data-site-text]'), picker = box.querySelector('.hc-picker'), state = box.querySelector('.hc-color-state'), reset = box.querySelector('[data-color-reset]');
      const set = (v) => {
        hidden.value = v; if (v) picker.value = v;
        state.textContent = v || 'Using your theme’s colour'; reset.hidden = !v;
        box.querySelectorAll('.hc-swatch').forEach((s) => s.classList.toggle('on', s.dataset.swatch === v));
      };
      picker.addEventListener('input', () => set(picker.value));
      box.querySelectorAll('[data-swatch]').forEach((s) => s.addEventListener('click', () => set(s.dataset.swatch)));
      reset.addEventListener('click', () => set(''));
    });

    panel.querySelectorAll('[data-save-card]').forEach((btn) => btn.addEventListener('click', async () => {
      const c = btn.closest('.hc-card'), msg = c.querySelector('.st-msg');
      const values = {};
      c.querySelectorAll('[data-site-text]').forEach((el) => { values[el.dataset.siteText] = el.value; });
      btn.disabled = true; msg.className = 'st-msg'; msg.textContent = 'Saving…';
      try {
        await api('PUT', '/api/admin/site-content', { values });
        msg.className = 'st-msg ok'; msg.textContent = '✓ Saved. Your homepage now shows this.';
        toast('Saved. Your homepage now shows your changes.');
      } catch (err) { msg.className = 'st-msg bad'; msg.textContent = err.message; }
      btn.disabled = false;
    }));
    panel.querySelectorAll('[data-site-upload]').forEach((input) => input.addEventListener('change', async () => {
      const key = input.closest('.hc-image').dataset.key;
      const file = input.files[0];
      if (!file) return;
      try {
        const prepared = await preparePhotos([file]);
        if (!prepared.length) return;
        toast('Uploading…');
        await api('POST', `/api/admin/site-image/${key}`, { data: await blobToBase64(prepared[0].blob) });
        toast('Picture updated.');
        await renderSite(); window.scrollTo(0, keepY);
      } catch (err) { if (err.message !== 'cancelled') fail(err); }
    }));
    panel.querySelectorAll('[data-site-reset]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('DELETE', `/api/admin/site-image/${b.closest('.hc-image').dataset.key}`); toast('Picture removed.'); await renderSite(); window.scrollTo(0, keepY); } catch (err) { fail(err); }
    }));
  }

  function renderCategories() {
    $('#adminPanel').innerHTML = `
      <div class="admin-card">
        <h2>Categories</h2>
        <p class="admin-muted">These are the filters shoppers see above the products on the shop page (for example Clothing, Home, Gifts). A product can be in several. Assign products on the <strong>Products &amp; photos</strong> tab. Drag a row, or use the arrows, to change the order the filters appear in. A hidden category (or one with no products) isn't shown to shoppers.</p>
        <form id="catAdd" class="admin-toolbar" style="margin:14px 0;">
          <input type="text" id="catNew" class="admin-search" maxlength="60" placeholder="New category name, e.g. Clothing" required>
          <button type="submit" class="btn-small">Add category</button>
        </form>
        ${categories.length ? `<ol class="admin-rank-list" id="catList">${categories.map((c, i) => `
          <li class="admin-rank admin-cat-row" draggable="true" data-id="${c.id}">
            <span class="admin-handle" title="Drag to reorder">\u2807</span>
            <span class="admin-rank-n">${i + 1}</span>
            <span class="admin-cat-fields">
              <input type="text" data-c="name" maxlength="60" value="${esc(c.name)}" aria-label="Category name">
              <span class="admin-cat-addr"><span class="admin-muted">/?category=</span><input type="text" data-c="slug" maxlength="80" value="${esc(c.slug)}" aria-label="Category address"></span>
              <label class="admin-check"><input type="checkbox" data-c="active" ${c.active ? 'checked' : ''}> Visible</label>
              <span class="admin-muted">${c.products} product${c.products === 1 ? '' : 's'}</span>
            </span>
            <span class="admin-rank-btns">
              <button type="button" data-cmove="up" title="Move up" ${i === 0 ? 'disabled' : ''}>\u25B2</button>
              <button type="button" data-cmove="down" title="Move down" ${i === categories.length - 1 ? 'disabled' : ''}>\u25BC</button>
            </span>
            <button type="button" class="btn-small" data-csave>Save</button>
            <button type="button" class="btn-small btn-danger" data-cdelete>Delete</button>
          </li>`).join('')}</ol>` : '<p class="admin-muted">No categories yet. Add your first one above.</p>'}
      </div>`;

    $('#catAdd').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { category } = await api('POST', '/api/admin/categories', { name: $('#catNew').value });
        await loadProducts();
        toast(`Added "${category.name}". Tick it on products to put them in this category.`);
        renderCategories();
      } catch (err) { fail(err); }
    });

    const list = $('#catList');
    if (!list) return;

    const saveOrder = async (ids) => {
      try {
        await api('PUT', '/api/admin/categories-order', { ids });
        await loadProducts();
        toast('Category order saved.');
      } catch (err) { fail(err); await loadProducts(); }
      renderCategories();
    };

    list.addEventListener('click', async (e) => {
      const li = e.target.closest('.admin-cat-row');
      if (!li) return;
      const id = parseInt(li.dataset.id, 10);
      const c = categories.find((x) => x.id === id);

      const move = e.target.closest('[data-cmove]');
      if (move) {
        const ids = categories.map((x) => x.id);
        const i = ids.indexOf(id);
        const j = move.dataset.cmove === 'up' ? i - 1 : i + 1;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        return saveOrder(ids);
      }

      if (e.target.closest('[data-csave]')) {
        try {
          await api('PUT', `/api/admin/categories/${id}`, {
            name: $('[data-c=name]', li).value, slug: $('[data-c=slug]', li).value, active: $('[data-c=active]', li).checked
          });
          await loadProducts();
          toast('Saved.');
          renderCategories();
        } catch (err) { fail(err); }
        return;
      }

      if (e.target.closest('[data-cdelete]')) {
        const n = c.products;
        if (!confirm(`Delete the category "${c.name}"?\n\n${n ? `Its ${n} product${n === 1 ? '' : 's'} stay in the shop \u2014 they just lose this label.` : 'No products are in it.'}`)) return;
        try {
          const r = await api('DELETE', `/api/admin/categories/${id}`);
          await loadProducts();
          toast(`Deleted "${r.removed}".`);
          renderCategories();
        } catch (err) { fail(err); }
      }
    });

    // drag to reorder
    let dragId = null;
    list.addEventListener('dragstart', (e) => {
      if (e.target.closest('input')) { e.preventDefault(); return; } // don't start a drag from a text box
      const li = e.target.closest('.admin-cat-row');
      if (!li) return;
      dragId = parseInt(li.dataset.id, 10);
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(dragId));
      li.classList.add('dragging');
    });
    list.addEventListener('dragend', () => { dragId = null; list.querySelectorAll('.dragging,.drop-target').forEach((x) => x.classList.remove('dragging', 'drop-target')); });
    list.addEventListener('dragover', (e) => {
      const li = e.target.closest('.admin-cat-row');
      if (!li || dragId === null) return;
      e.preventDefault();
      list.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
      li.classList.add('drop-target');
    });
    list.addEventListener('drop', (e) => {
      const li = e.target.closest('.admin-cat-row');
      if (!li || dragId === null) return;
      e.preventDefault();
      const target = parseInt(li.dataset.id, 10);
      if (target === dragId) return;
      const ids = categories.map((x) => x.id).filter((x) => x !== dragId);
      ids.splice(ids.indexOf(target), 0, dragId);
      saveOrder(ids);
    });
  }

  // ---------- shop order (ranking) ----------
  function renderOrder() {
    let ids = products.map((p) => p.id);
    const original = ids.join(',');
    const byId = new Map(products.map((p) => [p.id, p]));
    let dragId = null;

    const status = (p) => !p.active ? '<span class="admin-flag">hidden</span>'
      : Math.max(p.quantity - p.reserved, 0) > 0 ? '<span class="admin-ok">in stock</span>' : '<span class="admin-muted">sold out</span>';

    function draw() {
      const dirty = ids.join(',') !== original;
      $('#adminPanel').innerHTML = `
        <div class="admin-card">
          <h2>Shop order</h2>
          <p class="admin-muted">This is the order products appear in on the shop page. Drag a row, or use the arrows, then press <strong>Save order</strong>. Hidden products keep their place but don't show in the shop. New products start at the top.</p>
          <div class="admin-product-actions" style="margin:12px 0;">
            <button class="btn-small" id="rankSave" ${dirty ? '' : 'disabled'}>Save order</button>
            <button class="btn-small btn-ghost" id="rankReset" ${dirty ? '' : 'disabled'}>Undo changes</button>
            ${dirty ? '<span class="admin-flag">Unsaved changes</span>' : ''}
          </div>
          <ol class="admin-rank-list" id="rankList">
            ${ids.map((id, i) => { const p = byId.get(id); return `
              <li class="admin-rank" draggable="true" data-id="${id}">
                <span class="admin-handle" title="Drag to reorder">\u2807</span>
                <span class="admin-rank-n">${i + 1}</span>
                ${thumb(p)}
                <span class="admin-rank-name"><strong>${esc(p.name)}</strong>
                  <span class="admin-muted">${esc(p.sku || '')} \u00B7 ${p.price == null ? '' : rupees(p.price)} \u00B7 ${status(p)}</span></span>
                <span class="admin-rank-btns">
                  <button type="button" data-move="top" title="Move to top" ${i === 0 ? 'disabled' : ''}>\u2912</button>
                  <button type="button" data-move="up" title="Move up" ${i === 0 ? 'disabled' : ''}>\u25B2</button>
                  <button type="button" data-move="down" title="Move down" ${i === ids.length - 1 ? 'disabled' : ''}>\u25BC</button>
                </span>
              </li>`; }).join('')}
          </ol>
        </div>`;

      $('#rankSave').addEventListener('click', async () => {
        $('#rankSave').disabled = true;
        try {
          await api('PUT', '/api/admin/products-order', { ids });
          await loadProducts();
          toast('Shop order saved \u2014 the shop page now shows this order.');
          renderOrder();
        } catch (err) { fail(err); draw(); }
      });
      $('#rankReset').addEventListener('click', () => { ids = products.map((p) => p.id); draw(); });

      const list = $('#rankList');
      const move = (id, to) => { ids = ids.filter((x) => x !== id); ids.splice(to, 0, id); draw(); };

      list.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-move]');
        if (!btn) return;
        const id = parseInt(btn.closest('.admin-rank').dataset.id, 10);
        const i = ids.indexOf(id);
        move(id, btn.dataset.move === 'top' ? 0 : btn.dataset.move === 'up' ? i - 1 : i + 1);
      });

      list.addEventListener('dragstart', (e) => {
        const li = e.target.closest('.admin-rank');
        if (!li) return;
        dragId = parseInt(li.dataset.id, 10);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(dragId)); // Firefox needs data to start a drag
        li.classList.add('dragging');
      });
      list.addEventListener('dragend', () => { dragId = null; list.querySelectorAll('.dragging,.drop-target').forEach((x) => x.classList.remove('dragging', 'drop-target')); });
      list.addEventListener('dragover', (e) => {
        const li = e.target.closest('.admin-rank');
        if (!li || dragId === null) return;
        e.preventDefault();
        list.querySelectorAll('.drop-target').forEach((x) => x.classList.remove('drop-target'));
        li.classList.add('drop-target');
      });
      list.addEventListener('drop', (e) => {
        const li = e.target.closest('.admin-rank');
        if (!li || dragId === null) return;
        e.preventDefault();
        const target = parseInt(li.dataset.id, 10);
        if (target !== dragId) move(dragId, ids.indexOf(target));
      });
    }
    draw();
  }

  // ---------- orders ----------
  let orderFilter = 'unfulfilled';

  async function renderOrders() {
    const panel = $('#adminPanel');
    panel.innerHTML = '<div class="admin-card"><p class="admin-muted">Loading\u2026</p></div>';
    let data;
    try { data = await api('GET', `/api/admin/orders?filter=${orderFilter}`); } catch (err) { return fail(err); }
    const { orders, counts } = data;
    { const b = $('#orderBadge'); if (b) { b.textContent = counts.unfulfilled; b.hidden = !counts.unfulfilled; } }
    const when = (t) => esc(new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }));

    const card = (o) => `
      <details class="admin-product" data-id="${o.id}" ${orderFilter === 'unfulfilled' ? 'open' : ''}>
        <summary>
          <span class="admin-sum-name"><strong>Order #${o.id}</strong>
            <span class="admin-muted">${esc(o.customerName || 'Customer')} \u00b7 ${when(o.paidAt || o.createdAt)}</span></span>
          <span class="admin-sum-meta">${rupees(o.total)}</span>
          ${o.status === 'refund_needed' ? '<span class="admin-flag">Refund needed</span>'
            : o.fulfilled ? '<span class="admin-ok">Fulfilled</span>' : '<span class="admin-flag">To fulfil</span>'}
        </summary>
        <div class="admin-product-body">
          <div class="admin-table-wrap"><table class="admin-table">
            <thead><tr><th>Item</th><th class="num">Qty</th><th class="num">Amount</th></tr></thead>
            <tbody>${o.items.map((i) => `<tr><td>${esc(i.name)}</td><td class="num">${esc(i.qty)}</td><td class="num">${rupees(i.lineTotal)}</td></tr>`).join('')}
              ${o.shipping ? `<tr><td colspan="2">Delivery</td><td class="num">${rupees(o.shipping)}</td></tr>` : ''}
              <tr><td colspan="2"><strong>Total paid</strong></td><td class="num"><strong>${rupees(o.total)}</strong></td></tr></tbody>
          </table></div>
          <p><strong>${esc(o.customerName || '')}</strong><br>
            ${o.phone ? `Phone: ${esc(o.phone)}<br>` : ''}${o.customerEmail ? `Email: ${esc(o.customerEmail)}<br>` : ''}${o.instagram ? `Instagram: <a href="https://instagram.com/${encodeURIComponent(o.instagram)}" target="_blank" rel="noopener">@${esc(o.instagram)}</a>${o.instagramOrders > 1 ? ` <span class="admin-muted">(${esc(o.instagramOrders)} orders from this account)</span>` : ''}<br>` : ''}
            <span style="white-space:pre-line">${esc(o.address)}</span></p>
          <p class="admin-muted">Payment ${esc(o.paymentId || '\u2014')}</p>
          ${o.status === 'refund_needed' ? '<p class="admin-flag">This was paid after the item sold out. Refund it in Razorpay \u2014 do not ship.</p>'
            : o.fulfilled ? `
            <p class="admin-ok">Fulfilled ${when(o.fulfilledAt)} by ${esc(o.fulfilledBy || '')}</p>
            <p>${o.courier ? `Courier: ${esc(o.courier)}<br>` : ''}${o.trackingNumber ? `Tracking: ${esc(o.trackingNumber)}<br>` : ''}${o.note ? `Note: ${esc(o.note)}` : ''}</p>
            <button class="btn-small btn-ghost" data-unfulfill="${o.id}">Undo</button>`
            : `
            <div class="admin-form-grid">
              <label>Courier<input type="text" maxlength="60" placeholder="e.g. Delhivery" data-f="courier"></label>
              <label>Tracking number<input type="text" maxlength="80" data-f="tracking"></label>
              <label class="admin-wide">Note<input type="text" maxlength="500" data-f="note"></label>
            </div>
            <button class="btn-small" data-fulfill="${o.id}">Mark as fulfilled</button>`}
        </div>
      </details>`;

    panel.innerHTML = `
      <div class="admin-toolbar">
        ${[['unfulfilled', `To fulfil (${counts.unfulfilled})`], ['fulfilled', `Fulfilled (${counts.fulfilled})`], ['all', 'All']].map(([k, label]) =>
          `<button class="btn-small ${orderFilter === k ? '' : 'btn-ghost'}" data-filter="${k}">${label}</button>`).join('')}
      </div>
      ${orders.length ? orders.map(card).join('') : '<div class="admin-card"><p class="admin-muted">No orders here.</p></div>'}`;

    panel.querySelectorAll('[data-filter]').forEach((b) => b.addEventListener('click', () => { orderFilter = b.dataset.filter; renderOrders(); }));
    panel.querySelectorAll('[data-fulfill]').forEach((b) => b.addEventListener('click', async () => {
      const box = b.closest('.admin-product-body');
      const val = (f) => box.querySelector(`[data-f="${f}"]`).value;
      b.disabled = true;
      try {
        await api('POST', `/api/admin/orders/${b.dataset.fulfill}/fulfill`, { courier: val('courier'), trackingNumber: val('tracking'), note: val('note') });
        toast('Order marked as fulfilled.');
        renderOrders();
      } catch (err) { b.disabled = false; fail(err); }
    }));
    panel.querySelectorAll('[data-unfulfill]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm('Mark this order as not fulfilled?')) return;
      try {
        await api('POST', `/api/admin/orders/${b.dataset.unfulfill}/unfulfill`, {});
        renderOrders();
      } catch (err) { fail(err); }
    }));
  }

  // ---------- activity ----------
  async function renderActivity() {
    $('#adminPanel').innerHTML = '<div class="admin-card"><p class="admin-muted">Loading\u2026</p></div>';
    try {
      const [{ log }, { log: priceLog }] = await Promise.all([
        api('GET', '/api/admin/inventory-log'),
        api('GET', '/api/admin/price-log')
      ]);
      const when = (t) => esc(new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }));
      $('#adminPanel').innerHTML = `
        <div class="admin-card">
          <h2>Recent price changes</h2>
          ${priceLog.length ? `
          <div class="admin-table-wrap"><table class="admin-table">
            <thead><tr><th>When</th><th>Product</th><th class="num">Was</th><th class="num">Now</th><th>Note</th><th>By</th></tr></thead>
            <tbody>${priceLog.map((l) => `
              <tr>
                <td>${when(l.created_at)}</td>
                <td>${esc(l.name || l.sku)} <span class="admin-muted">${esc(l.sku)}</span></td>
                <td class="num">${l.old_price == null ? '\u2014' : rupees(l.old_price)}</td>
                <td class="num ${l.old_price != null && l.new_price < l.old_price ? 'neg' : 'pos'}">${rupees(l.new_price)}</td>
                <td>${esc(l.note || '')}</td>
                <td class="admin-muted">${esc(l.admin_email || '')}</td>
              </tr>`).join('')}</tbody>
          </table></div>` : '<p class="admin-muted">No price changes yet.</p>'}
        </div>
        <div class="admin-card">
          <h2>Recent stock changes</h2>
          ${log.length ? `
          <div class="admin-table-wrap"><table class="admin-table">
            <thead><tr><th>When</th><th>Product</th><th class="num">Change</th><th class="num">On shelf after</th><th>Note</th><th>By</th></tr></thead>
            <tbody>${log.map((l) => `
              <tr>
                <td>${when(l.created_at)}</td>
                <td>${esc(l.name || l.sku)} <span class="admin-muted">${esc(l.sku)}</span></td>
                <td class="num ${l.change < 0 ? 'neg' : 'pos'}">${l.change > 0 ? '+' : ''}${l.change}</td>
                <td class="num">${l.quantity_after}</td>
                <td>${esc(l.note || '')}</td>
                <td class="admin-muted">${esc(l.admin_email || '')}</td>
              </tr>`).join('')}</tbody>
          </table></div>` : '<p class="admin-muted">No changes yet.</p>'}
        </div>`;
    } catch (err) { fail(err); }
  }

  // ---------- start ----------
  (async function start() {
    const user = await ffFetchMe();
    if (!user) return showLogin();
    if (!user.isAdmin) {
      return showMessage(`
        <h1>No admin access</h1>
        <p class="admin-muted">You're logged in as ${esc(user.email)}, but this account isn't an admin.</p>
        <a href="/index.html" class="btn">Back to the shop</a>`);
    }
    const out = document.getElementById('adminLogout');
    out.style.display = '';
    out.addEventListener('click', async (e) => {
      e.preventDefault();
      await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
      location.reload();
    });
    try {
      await loadProducts();
      // open on the screen named in the address (for example #orders), otherwise on Home
      const wanted = location.hash.slice(1);
      tab = PAGES[wanted] ? wanted : 'home';
      renderShell();
    } catch (err) {
      showMessage(`<p class="auth-error show">${esc(err.message)}</p>`);
    }
  })();
})();
