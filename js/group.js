// ---------- "More in this group" options on product pages ----------
// js/product.js calls ffProductGroup() once the page has been drawn.
// Asks the API which other products share this product's group (e.g. all
// lip tints) and shows them as links. Clicking one opens that product's own
// page, so the slug in the URL changes with it.
async function ffProductGroup() {
  const info = document.querySelector('.pdp-info');
  const slug = (location.pathname.match(/\/([a-z0-9-]+?)(?:\.html)?$/i) || [])[1];
  if (!info || !slug) return;

  let data;
  try {
    const res = await fetch('/api/products/' + encodeURIComponent(slug) + '/group');
    if (!res.ok) return;
    data = await res.json();
  } catch (err) {
    return;
  }
  if (!data.group || data.items.length < 2) return;

  const options = data.items.map((item) => {
    const current = item.slug === slug;
    // item.image is already a site path ("/media/…" or "/api/images/…"); don't add another slash.
    const img = item.image ? '<img src="' + ffEscapeHtml(encodeURI(item.image)) + '" alt="">' : '';
    // Each variant is its own product; its size tag (else colour, else name) tells them apart.
    const label = ffEscapeHtml(item.size || item.colour || item.name);
    const inner = img + '<span>' + label + (item.inStock ? '' : ' <small>Sold out</small>') + '</span>';
    return current
      ? '<span class="group-option current" aria-current="page" title="' + ffEscapeHtml(item.name) + '">' + inner + '</span>'
      : '<a class="group-option" href="' + ffEscapeHtml(item.link) + '" title="' + ffEscapeHtml(item.name) + '">' + inner + '</a>';
  }).join('');

  const box = document.createElement('div');
  box.className = 'pdp-group';
  box.innerHTML = '<h2>Other options \u2014 ' + ffEscapeHtml(data.group) + '</h2><div class="group-options">' + options + '</div>';
  const buy = info.querySelector('.pdp-buy-actions');
  info.insertBefore(box, buy || null);
}
