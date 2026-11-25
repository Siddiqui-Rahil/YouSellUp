// Hero carousel — fade transition
const slides = document.querySelectorAll('.slide');
const dots = document.querySelectorAll('.dot');
let current = 0;
const total = slides.length;

function goToSlide(index){
  slides[current].classList.remove('active');
  dots[current].classList.remove('active');
  current = index;
  slides[current].classList.add('active');
  dots[current].classList.add('active');
}

function nextSlide(){
  goToSlide((current + 1) % total);
}

let timer;
if (total > 0) {
  timer = setInterval(nextSlide, 5000);

  dots.forEach(dot => {
    dot.addEventListener('click', () => {
      clearInterval(timer);
      goToSlide(parseInt(dot.dataset.index));
      timer = setInterval(nextSlide, 5000);
    });
  });
}

// ---------- Notify Me modal ----------
const notifyModal = document.getElementById('notifyModal');
const notifyClose = document.getElementById('notifyClose');
const notifyProductName = document.getElementById('notifyProductName');
const notifyForm = document.getElementById('notifyForm');
const notifyEmail = document.getElementById('notifyEmail');
const notifySuccess = document.getElementById('notifySuccess');
// Shown if saving the request fails (the success message is only shown once it's saved).
const notifyError = document.createElement('p');
notifyError.className = 'auth-error';
const showNotifyError = (msg) => { notifyError.textContent = msg; notifyError.classList.toggle('show', !!msg); };
if (notifyForm) notifyForm.after(notifyError);

let activeProduct = '';
let activeSku = '';

function openNotifyModal(productName, sku){
  activeProduct = productName;
  activeSku = sku || '';
  showNotifyError('');
  notifyProductName.textContent = productName;
  notifyForm.style.display = '';
  notifySuccess.classList.remove('show');
  notifyEmail.value = '';
  notifyModal.classList.add('open');
}

function closeNotifyModal(){
  notifyModal.classList.remove('open');
}

if (notifyModal) {
  // Delegated: the shop grid and product pages are drawn after the page loads.
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.notify-btn');
    if (btn) openNotifyModal(btn.dataset.product || 'this item', btn.dataset.sku);
  });

  notifyClose.addEventListener('click', closeNotifyModal);

  notifyModal.addEventListener('click', (e) => {
    if (e.target === notifyModal) closeNotifyModal();
  });
}

// ---------- PDP photo gallery ----------
document.addEventListener('click', (e) => {
  const thumb = e.target.closest('.pdp-thumb');
  const main = document.getElementById('pdpMainImage');
  if (!thumb || !main) return;
  main.src = thumb.dataset.full;
  document.querySelectorAll('.pdp-thumb').forEach(t => t.classList.remove('active'));
  thumb.classList.add('active');
});

if (notifyForm) {
  notifyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = notifyEmail.value.trim();
    if (!email) return;
    const btn = notifyForm.querySelector('button[type="submit"]');
    btn.disabled = true;
    showNotifyError('');
    try {
      const res = await fetch('/api/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': (await ffEnsureCsrf()) || '' },
        credentials: 'same-origin',
        body: JSON.stringify({ email, productId: activeSku })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save your request. Please try again.');
      notifyForm.style.display = 'none';
      notifySuccess.classList.add('show');
    } catch (err) {
      showNotifyError(err.message);
    }
    btn.disabled = false;
  });
}

// ---------- Add to Cart / Buy Now (PDP) ----------
const basePath = window.location.pathname.includes('/products/') ? '../' : '';

// Where to show a message: under the buttons of a shop-grid card, or on the product page.
function buyMsgFor(btn){
  const card = btn && btn.closest('.product-card');
  if (!card) return document.getElementById('pdpBuyMsg'); // drawn by js/product.js, so look it up now
  let el = card.querySelector('.card-msg');
  if (!el) {
    el = document.createElement('p');
    el.className = 'pdp-buy-msg card-msg';
    card.querySelector('.card-actions').after(el);
  }
  return el;
}

function showBuyMsg(text, isError, btn){
  const el = buyMsgFor(btn);
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  el.classList.toggle('error', !!isError);
}

async function addToCart(productId, btn){
  const csrf = await ffEnsureCsrf();
  const res = await fetch(`${basePath}api/cart/add`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf || '' },
    credentials: 'same-origin',
    body: JSON.stringify({ productId, qty: 1 })
  });

  const data = await res.json();
  if (!res.ok) {
    showBuyMsg(data.error || 'Could not add to cart.', true, btn);
    return null;
  }
  return data;
}

// Delegated: the buttons are drawn by js/product.js after the page loads.
document.addEventListener('click', async (e) => {
  const buy = e.target.closest('.buy-now-btn');
  const add = buy ? null : e.target.closest('.add-to-cart-btn');
  const btn = buy || add;
  if (!btn || btn.disabled) return;

  btn.disabled = true;
  showBuyMsg(buy ? 'Preparing checkout…' : 'Adding…', false, btn);
  const data = await addToCart(btn.dataset.productId, btn);
  btn.disabled = false;
  if (!data) return;

  if (buy) {
    window.location.href = `${basePath}checkout.html`;
    return;
  }
  showBuyMsg('Added to cart!', false, btn);
  ffUpdateCartBadge(data.items ? data : await ffFetchCart()); // the add response already is the cart
});
