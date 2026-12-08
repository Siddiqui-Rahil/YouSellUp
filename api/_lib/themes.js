// Storefront themes. A theme only changes how a store LOOKS (colours, fonts, spacing,
// which homepage sections show). It never touches commerce logic: products, stock,
// cart, checkout, orders and payments are the same code for every theme.
//
// Themes are defined here, in code, and styled by css/style.css (the "THEMES" section).
// Nothing a merchant or visitor supplies is ever executed: a merchant's choices are
// validated below against fixed lists and stored as plain JSON in the `settings` table.
//
// The look for a store = a theme id + a small settings object. A store that never picked
// a theme gets DEFAULT_THEME with no settings, which is exactly the original dark design.

const DEFAULT_THEME = 'aurora';

// Fonts a merchant can choose (loaded from Google Fonts on the storefront only when used).
const FONTS = {
  'Poppins': 'Poppins:wght@300;400;500;600',
  'Playfair Display': 'Playfair+Display:wght@500;600;700',
  'Inter': 'Inter:wght@300;400;500;600',
  'Lora': 'Lora:wght@500;600;700',
  'DM Sans': 'DM+Sans:wght@300;400;500;600',
  'Montserrat': 'Montserrat:wght@300;400;500;600',
  'Space Grotesk': 'Space+Grotesk:wght@400;500;600;700',
  'Cormorant Garamond': 'Cormorant+Garamond:wght@500;600;700',
  'Nunito': 'Nunito:wght@400;600;700;800',
  'Outfit': 'Outfit:wght@300;400;500;600;700'
};
const fontUrl = (name) => FONTS[name] ? `https://fonts.googleapis.com/css2?family=${FONTS[name]}&display=swap` : null;

// `preview` colours draw the little mock-up in the gallery. `defaults` are what the theme
// itself looks like, shown in the customizer when the merchant hasn't changed anything.
const THEMES = [
  {
    id: 'aurora', name: 'Aurora', layout: 'Glass grid', mode: 'dark',
    blurb: 'Dark, glassy and glowing. The original look of the platform.',
    features: ['Frosted header', 'Scroll glow effects', 'Glass product cards'],
    preview: { bg: '#0a0911', surface: '#1b1830', text: '#ece8f7', accent: '#7d5fbf' },
    defaults: { accent: '#7d5fbf', heading_font: 'Playfair Display', body_font: 'Poppins', radius: '0', card: 'glass', hero: 'full', grid: '4' }
  },
  {
    id: 'daylight', name: 'Daylight', layout: 'Clean grid', mode: 'light',
    blurb: 'Bright, airy and easy to read. Works for almost any product.',
    features: ['Light background', 'Soft shadows', 'Rounded cards'],
    preview: { bg: '#fafaf8', surface: '#ffffff', text: '#1d2230', accent: '#4f6bed' },
    defaults: { accent: '#4f6bed', heading_font: 'Inter', body_font: 'Inter', radius: '12', card: 'glass', hero: 'full', grid: '4' }
  },
  {
    id: 'boutique', name: 'Boutique', layout: 'Editorial', mode: 'light',
    blurb: 'Warm cream and elegant serif type, made for fashion and gifts.',
    features: ['Serif headings', 'Tall product photos', 'Flat, borderless cards'],
    preview: { bg: '#f6f0e6', surface: '#fffaf1', text: '#2c2420', accent: '#9a6b4f' },
    defaults: { accent: '#9a6b4f', heading_font: 'Cormorant Garamond', body_font: 'Poppins', radius: '0', card: 'flat', hero: 'full', grid: '4' }
  },
  {
    id: 'neon', name: 'Neon', layout: 'Bold', mode: 'dark',
    blurb: 'Near-black with a vivid accent and heavy outlines. Loud and modern.',
    features: ['High contrast', 'Heavy outlines', 'Uppercase headings'],
    preview: { bg: '#05050a', surface: '#0f0f18', text: '#f4f4f8', accent: '#00e5a8' },
    defaults: { accent: '#00e5a8', heading_font: 'Space Grotesk', body_font: 'Space Grotesk', radius: '0', card: 'outline', hero: 'full', grid: '4' }
  },
  {
    id: 'mono', name: 'Mono', layout: 'Minimal', mode: 'light',
    blurb: 'Black, white and nothing else. Lets your products do the talking.',
    features: ['Black & white', 'Hairline borders', 'No decoration'],
    preview: { bg: '#ffffff', surface: '#ffffff', text: '#111111', accent: '#111111' },
    defaults: { accent: '#111111', heading_font: 'Inter', body_font: 'Inter', radius: '0', card: 'outline', hero: 'compact', grid: '4' }
  },
  {
    id: 'terra', name: 'Terra', layout: 'Soft & friendly', mode: 'light',
    blurb: 'Earthy, warm and rounded. Good for food, home and handmade goods.',
    features: ['Earth tones', 'Very rounded cards', 'Friendly type'],
    preview: { bg: '#f4ede4', surface: '#fbf7f1', text: '#33261c', accent: '#c2653a' },
    defaults: { accent: '#c2653a', heading_font: 'Lora', body_font: 'DM Sans', radius: '20', card: 'glass', hero: 'full', grid: '4' }
  },
  {
    id: 'midnight', name: 'Midnight', layout: 'Luxe', mode: 'dark',
    blurb: 'Deep navy with a gold accent and serif type. Feels premium: jewellery, watches, fine goods.',
    features: ['Navy and gold', 'Elegant serif headings', 'Slim outlined cards'],
    preview: { bg: '#0b1020', surface: '#141b33', text: '#eef0f7', accent: '#d4a85a' },
    defaults: { accent: '#d4a85a', heading_font: 'Cormorant Garamond', body_font: 'Montserrat', radius: '0', card: 'outline', hero: 'full', grid: '4' }
  },
  {
    id: 'bloom', name: 'Bloom', layout: 'Soft & pretty', mode: 'light',
    blurb: 'Blush pink, rounded and gentle. A natural fit for beauty, self-care and gifts.',
    features: ['Blush pink palette', 'Pill-shaped corners', 'Soft shadows'],
    preview: { bg: '#fff5f7', surface: '#ffffff', text: '#3b2530', accent: '#e0567d' },
    defaults: { accent: '#e0567d', heading_font: 'Nunito', body_font: 'Nunito', radius: '20', card: 'glass', hero: 'full', grid: '4' }
  },
  {
    id: 'fresh', name: 'Fresh', layout: 'Friendly shop', mode: 'light',
    blurb: 'Crisp white with leafy green. Great for groceries, health foods and plants.',
    features: ['Fresh green accent', 'Big friendly buttons', 'Rounded cards'],
    preview: { bg: '#f6fbf6', surface: '#ffffff', text: '#1c2b1f', accent: '#2e9e5b' },
    defaults: { accent: '#2e9e5b', heading_font: 'Outfit', body_font: 'Nunito', radius: '12', card: 'glass', hero: 'full', grid: '4' }
  },
  {
    id: 'ocean', name: 'Ocean', layout: 'Clean & calm', mode: 'light',
    blurb: 'Cool blues and plenty of white space. Trustworthy for electronics and everyday items.',
    features: ['Cool blue palette', 'Light, airy layout', 'Gentle shadows'],
    preview: { bg: '#f2f8fc', surface: '#ffffff', text: '#14283a', accent: '#0b7fc4' },
    defaults: { accent: '#0b7fc4', heading_font: 'DM Sans', body_font: 'DM Sans', radius: '12', card: 'glass', hero: 'full', grid: '4' }
  },
  {
    id: 'sunset', name: 'Sunset', layout: 'Warm & bold', mode: 'dark',
    blurb: 'Dark plum with a glowing orange-pink accent. Energetic, made for streetwear and food.',
    features: ['Warm dark background', 'Glowing accent', 'Rounded cards'],
    preview: { bg: '#1a0f1c', surface: '#2a1830', text: '#fbeee8', accent: '#ff7a45' },
    defaults: { accent: '#ff7a45', heading_font: 'Outfit', body_font: 'Outfit', radius: '12', card: 'glass', hero: 'full', grid: '4' }
  },
  {
    id: 'pop', name: 'Pop', layout: 'Playful', mode: 'light',
    blurb: 'Sunny yellow, thick black outlines and chunky shadows. Fun, loud, impossible to miss.',
    features: ['Thick black outlines', 'Hard offset shadows', 'Chunky buttons'],
    preview: { bg: '#fff7d6', surface: '#ffffff', text: '#111111', accent: '#ff5a36' },
    defaults: { accent: '#ff5a36', heading_font: 'Space Grotesk', body_font: 'Space Grotesk', radius: '0', card: 'outline', hero: 'full', grid: '4' }
  }
];
const BY_ID = new Map(THEMES.map((t) => [t.id, t]));

// What a merchant may customize. Everything is checked against these lists.
const SCHEMA = {
  accent:        { type: 'color',  label: 'Accent colour' },
  heading_font:  { type: 'enum',   label: 'Heading font', options: Object.keys(FONTS) },
  body_font:     { type: 'enum',   label: 'Body font',    options: Object.keys(FONTS) },
  radius:        { type: 'enum',   label: 'Corner roundness', options: ['0', '4', '12', '20'], names: { 0: 'Square', 4: 'Slight', 12: 'Rounded', 20: 'Very rounded' } },
  card:          { type: 'enum',   label: 'Product card style', options: ['glass', 'flat', 'outline'], names: { glass: 'Filled', flat: 'Flat', outline: 'Outlined' } },
  grid:          { type: 'enum',   label: 'Products per row on desktop', options: ['1', '2', '3', '4'] },
  grid_mobile:   { type: 'enum',   label: 'Products per row on phones', options: ['1', '2', '3', '4'] },
  hero:          { type: 'enum',   label: 'Top of the homepage', options: ['full', 'compact', 'hidden', 'categories'], names: { full: 'Big banner', compact: 'Short banner', hidden: 'Nothing (products first)', categories: 'Category tiles instead of a banner' } },
  cat_format:    { type: 'enum',   label: 'How categories look', options: ['chips', 'tiles', 'circles', 'dropdown'], names: { chips: 'Buttons', tiles: 'Picture tiles', circles: 'Round pictures', dropdown: 'Dropdown list' } },
  cat_place:     { type: 'enum',   label: 'Where categories go', options: ['top', 'shop', 'bottom'], names: { top: 'Below the banner', shop: 'Above the products', bottom: 'Below the products' } },
  story_pos:     { type: 'enum',   label: 'Where "About us" goes', options: ['top', 'above', 'below', 'end'], names: { top: 'Right under the banner', above: 'Above the products', below: 'Below the products', end: 'At the very end of the page' } },
  tiles:         { type: 'enum',   label: 'Show all categories as picture tiles', options: ['yes', 'no'], names: { yes: 'Shown', no: 'Hidden' } },
  hero_dim:      { type: 'enum',   label: 'Darkness over banner pictures', options: ['none', 'light', 'medium', 'strong'], names: { none: 'None (show the picture as it is)', light: 'Light', medium: 'Medium', strong: 'Strong' } },
  slideshow:     { type: 'bool',   label: 'Fade between banner pictures' },
  hero_text:     { type: 'bool',   label: 'Show the headline and button on the banner' },
  hero_link:     { type: 'url',    label: 'Where a click on the banner goes (optional)', max: 200 },
  show_story:    { type: 'bool',   label: 'Show the "About us" section' },
  show_contact:  { type: 'bool',   label: 'Show the contact section' },
  show_shop_heading: { type: 'bool', label: 'Show the "Our products" heading' },
  show_categories:   { type: 'bool', label: 'Show category buttons above the products' },
  btn_style:     { type: 'enum',   label: 'Add to cart button style', options: ['outline', 'filled', 'soft'], names: { outline: 'Outlined', filled: 'Filled with your accent colour', soft: 'Soft tint' } },
  show_buy_now:  { type: 'bool',   label: 'Show the "Buy now" button on products' },
  show_badges:   { type: 'bool',   label: 'Show "In stock" labels on products' },
  order:         { type: 'enum',   label: 'Section order', options: ['story_first', 'shop_first'], names: { story_first: 'About us, then products', shop_first: 'Products, then About us' } },
  announcement:  { type: 'text',   label: 'Announcement bar (leave empty for none)', max: 120 }
};

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

// → { value } (only the keys that were set, in canonical form) or { error }
function cleanSettings(input) {
  if (input == null) return { value: {} };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'Invalid theme settings.' };
  const out = {};
  for (const [key, raw] of Object.entries(input)) {
    const def = SCHEMA[key];
    if (!def) return { error: `Unknown theme setting: ${key}` };
    if (raw === '' || raw === null || raw === undefined) continue; // "use the theme's own value"
    if (def.type === 'color') {
      if (typeof raw !== 'string' || !COLOR_RE.test(raw)) return { error: `"${def.label}" must be a hex colour like #4f6bed.` };
      out[key] = raw.toLowerCase();
    } else if (def.type === 'enum') {
      const v = String(raw);
      if (!def.options.includes(v)) return { error: `"${def.label}" has an invalid value.` };
      out[key] = v;
    } else if (def.type === 'bool') {
      if (typeof raw !== 'boolean') return { error: `"${def.label}" must be on or off.` };
      out[key] = raw;
    } else if (def.type === 'url') {
      if (typeof raw !== 'string') return { error: `"${def.label}" must be a web address.` };
      const u = raw.trim();
      if (u.length > def.max || !/^(https?:\/\/[^\s"'<>`\\]+|\/[^\s"'<>`\\]*)$/.test(u)) return { error: `"${def.label}" must start with https:// or / (for example /?category=skincare).` };
      if (u) out[key] = u;
    } else if (def.type === 'text') {
      if (typeof raw !== 'string') return { error: `"${def.label}" must be text.` };
      const t = raw.replace(/[\u0000-\u001f]/g, ' ').trim();
      if (t.length > def.max) return { error: `"${def.label}" is too long (max ${def.max} characters).` };
      if (t) out[key] = t;
    }
  }
  return { value: out };
}

// A saved theme ({ id, settings }) checked and normalised, or { error }.
function cleanTheme(input) {
  if (!input || typeof input !== 'object') return { error: 'Choose a theme.' };
  if (typeof input.id !== 'string' || !BY_ID.has(input.id)) return { error: 'Unknown theme.' };
  const s = cleanSettings(input.settings);
  if (s.error) return s;
  return { value: { id: input.id, settings: s.value } };
}

// What the storefront needs to render a theme: the id, light/dark, the merchant's settings and
// the font stylesheets to load. Anything stored that no longer validates falls back to the default.
function forStorefront(saved) {
  const clean = cleanTheme(saved);
  const theme = clean.value || { id: DEFAULT_THEME, settings: {} };
  const meta = BY_ID.get(theme.id);
  const fonts = new Set([meta.defaults.heading_font, meta.defaults.body_font]);
  if (theme.settings.heading_font) fonts.add(theme.settings.heading_font);
  if (theme.settings.body_font) fonts.add(theme.settings.body_font);
  return {
    id: theme.id, mode: meta.mode, settings: theme.settings, defaults: meta.defaults,
    fonts: [...fonts].map(fontUrl).filter(Boolean)
  };
}

// Safe to send to any browser (gallery cards).
const publicThemes = () => THEMES.map((t) => ({ id: t.id, name: t.name, layout: t.layout, mode: t.mode, blurb: t.blurb,
  features: t.features, preview: t.preview, defaults: t.defaults, mobile: true, license: 'Built in · free for every store' }));

const fontUrls = () => Object.fromEntries(Object.keys(FONTS).map((n) => [n, fontUrl(n)]));

module.exports = { DEFAULT_THEME, THEMES, SCHEMA, FONTS, fontUrls, cleanSettings, cleanTheme, forStorefront, publicThemes, BY_ID };
