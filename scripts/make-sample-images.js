// Draws the generic sample-product pictures in media/samples (plain SVG, no brand names).
const fs = require('fs'), path = require('path');
const out = path.join(__dirname, '..', 'media', 'samples');
const shapes = {
  mug: '<rect x="130" y="170" width="140" height="150" rx="18" fill="#fff"/><path d="M270 205h28a28 28 0 010 56h-28" fill="none" stroke="#fff" stroke-width="16"/><rect x="146" y="186" width="108" height="14" rx="7" fill="rgba(0,0,0,.12)"/>',
  candle: '<rect x="140" y="190" width="120" height="130" rx="14" fill="#fff"/><rect x="196" y="160" width="8" height="30" rx="4" fill="#5a4636"/><ellipse cx="200" cy="146" rx="12" ry="20" fill="#ffb347"/><rect x="156" y="236" width="88" height="40" rx="6" fill="rgba(0,0,0,.1)"/>',
  bag: '<path d="M160 190c0-50 80-50 80 0" fill="none" stroke="#fff" stroke-width="12"/><path d="M122 190h156l16 130H106z" fill="#fff"/><rect x="160" y="236" width="80" height="30" rx="6" fill="rgba(0,0,0,.1)"/>',
  tshirt: '<path d="M150 150l-60 36 26 44 34-18v108h100V212l34 18 26-44-60-36c-10 24-30 30-50 30s-40-6-50-30z" fill="#fff"/>',
  earbuds: '<circle cx="160" cy="215" r="44" fill="#fff"/><circle cx="240" cy="215" r="44" fill="#fff"/><rect x="152" y="250" width="16" height="70" rx="8" fill="#fff"/><rect x="232" y="250" width="16" height="70" rx="8" fill="#fff"/><circle cx="160" cy="215" r="14" fill="rgba(0,0,0,.12)"/><circle cx="240" cy="215" r="14" fill="rgba(0,0,0,.12)"/>',
  wallet: '<rect x="100" y="190" width="200" height="130" rx="18" fill="#fff"/><rect x="236" y="234" width="64" height="42" rx="10" fill="rgba(0,0,0,.14)"/><circle cx="256" cy="255" r="6" fill="#fff"/>',
  bottle: '<rect x="176" y="120" width="48" height="36" rx="8" fill="#fff"/><rect x="146" y="150" width="108" height="180" rx="30" fill="#fff"/><rect x="164" y="210" width="72" height="14" rx="7" fill="rgba(0,0,0,.12)"/>',
  plant: '<path d="M200 230c-50-10-70-60-60-90 40 10 60 40 60 90zM200 230c50-20 70-70 56-100-42 14-58 50-56 100z" fill="#fff"/><path d="M150 250h100l-14 74h-72z" fill="#fff"/><rect x="150" y="240" width="100" height="14" rx="5" fill="rgba(0,0,0,.14)"/>'
};
const items = [['ceramic-coffee-mug', 'mug', '#e08a5b', '#f5c18a'], ['soy-wax-candle', 'candle', '#b57ab8', '#e8b4d0'], ['canvas-tote-bag', 'bag', '#5aa0a8', '#a6d8d0'],
  ['classic-cotton-tee', 'tshirt', '#5b7ee0', '#a9c0f5'], ['wireless-earbuds', 'earbuds', '#3b3f5c', '#7d84b8'], ['leather-wallet', 'wallet', '#9a6b4f', '#d4a88a'],
  ['steel-water-bottle', 'bottle', '#3aa07a', '#9ad8b8'], ['desk-plant', 'plant', '#6ab04c', '#c6e8a8']];
fs.mkdirSync(out, { recursive: true });
for (const [name, shape, a, b] of items) {
  fs.writeFileSync(path.join(out, name + '.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/>${shapes[shape]}</svg>\n`);
}
console.log('wrote', items.length);
