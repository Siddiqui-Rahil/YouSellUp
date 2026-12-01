// Editable homepage content. Each field has a key that index.html refers to
// with data-cms / data-cms-img / data-cms-bg. The default is whatever the HTML
// already says, so an unedited site looks exactly as designed; the database
// only stores what the admin has changed.
const FIELDS = [
  { key: 'logo_image', group: 'Branding', label: 'Logo (shown in the header instead of the store name)', type: 'image' },
  { key: 'brand_color', group: 'Branding', label: 'Accent colour (hex, e.g. #7d5fbf)', type: 'text', max: 7 },

  { key: 'hero_image_1', group: 'Hero banner', label: 'Slide 1 image', type: 'image' },
  { key: 'hero_image_2', group: 'Hero banner', label: 'Slide 2 image', type: 'image' },
  { key: 'hero_image_3', group: 'Hero banner', label: 'Slide 3 image', type: 'image' },
  { key: 'hero_image_4', group: 'Hero banner', label: 'Slide 4 image', type: 'image' },
  { key: 'hero_title', group: 'Hero banner', label: 'Headline', type: 'text', max: 80 },
  { key: 'hero_subtitle', group: 'Hero banner', label: 'Sub-headline', type: 'text', max: 160 },
  { key: 'hero_button', group: 'Hero banner', label: 'Button text', type: 'text', max: 40 },

  { key: 'story_image', group: 'About us', label: 'About us image', type: 'image' },
  { key: 'story_title', group: 'About us', label: 'Heading', type: 'text', max: 80 },
  { key: 'story_text', group: 'About us', label: 'Paragraph', type: 'textarea', max: 1200 },
  { key: 'story_button', group: 'About us', label: 'Button text', type: 'text', max: 40 },

  { key: 'shop_title', group: 'Shop section', label: 'Heading', type: 'text', max: 80 },
  { key: 'shop_subtitle', group: 'Shop section', label: 'Sub-heading', type: 'textarea', max: 300 },

  { key: 'contact_title', group: 'Contact', label: 'Heading', type: 'text', max: 80 },
  { key: 'contact_text', group: 'Contact', label: 'Intro text', type: 'textarea', max: 300 },
  { key: 'contact_email', group: 'Contact', label: 'Email address', type: 'text', max: 120 },
  { key: 'contact_instagram', group: 'Contact', label: 'Instagram handle (without @)', type: 'text', max: 60 },
  { key: 'footer_text', group: 'Contact', label: 'Footer text', type: 'text', max: 120 }
];
const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
module.exports = { FIELDS, BY_KEY };
