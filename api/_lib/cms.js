// Editable homepage content. Each field has a key that index.html refers to
// with data-cms / data-cms-img / data-cms-bg. The default is whatever the HTML
// already says, so an unedited site looks exactly as designed; the database
// only stores what the admin has changed.
// `help` says in plain words where it shows up; `default` is the wording the page uses when nothing has been saved
// ({store} is replaced by the store's name). Groups are the cards in Admin → Homepage content, in order.
const GROUPS = [
  { name: 'Logo & colour', text: 'Your logo replaces the store name in the header, and your accent colour is used for buttons and highlights across the whole store.' },
  { name: 'Top banner', text: 'The big picture and headline at the very top of your homepage. Add up to four pictures and they fade from one to the next.' },
  { name: 'About us', text: 'A short introduction to your business, with a photo, just below the banner.' },
  { name: 'Shop heading', text: 'The title above your products.' },
  { name: 'Contact & footer', text: 'How customers can reach you, shown at the bottom of the homepage.' }
];
const FIELDS = [
  { key: 'logo_image', group: 'Logo & colour', label: 'Logo', type: 'image', help: 'Shown in the header instead of your store name. A PNG with a transparent background, about 400 pixels wide, looks best.' },
  { key: 'favicon_image', group: 'Logo & colour', label: 'Browser tab icon', type: 'image', help: 'The tiny picture on the browser tab and in bookmarks. A simple, square picture (at least 64 x 64 pixels) works best. If you leave it empty, your logo is used.' },
  { key: 'brand_color', group: 'Logo & colour', label: 'Accent colour', type: 'text', max: 7, help: 'Used for buttons, prices and highlights. Pick a colour, or leave it unset to use your theme\u2019s own.' },

  { key: 'hero_image_1', group: 'Top banner', label: 'Banner picture 1', type: 'image', help: 'A wide photo, at least 1600 pixels across, works best.' },
  { key: 'hero_image_2', group: 'Top banner', label: 'Banner picture 2', type: 'image', help: 'Optional. Fades in after picture 1.' },
  { key: 'hero_image_3', group: 'Top banner', label: 'Banner picture 3', type: 'image', help: 'Optional.' },
  { key: 'hero_image_4', group: 'Top banner', label: 'Banner picture 4', type: 'image', help: 'Optional.' },
  { key: 'hero_title', group: 'Top banner', label: 'Headline', type: 'text', max: 80, default: 'Welcome', help: 'The large text over the banner. Keep it short.' },
  { key: 'hero_subtitle', group: 'Top banner', label: 'Sub-headline', type: 'text', max: 160, default: 'Discover our latest products.', help: 'One line under the headline.' },
  { key: 'hero_button', group: 'Top banner', label: 'Button text', type: 'text', max: 40, default: 'Shop now', help: 'The button under the headline. It scrolls down to your products.' },

  { key: 'story_image', group: 'About us', label: 'Photo', type: 'image', help: 'Shown in a circle next to your text. A square photo works best.' },
  { key: 'story_title', group: 'About us', label: 'Heading', type: 'text', max: 80, default: 'About us', help: 'The title of this section.' },
  { key: 'story_text', group: 'About us', label: 'Your story', type: 'textarea', max: 1200, default: 'Tell your customers who you are, what you sell and why they will love it.', help: 'Who you are, what you sell and why customers will love it.' },
  { key: 'story_button', group: 'About us', label: 'Button text', type: 'text', max: 40, default: 'Shop the collection', help: 'The button under your story.' },

  { key: 'shop_title', group: 'Shop heading', label: 'Heading', type: 'text', max: 80, default: 'Our products', help: 'The title above your products.' },
  { key: 'shop_subtitle', group: 'Shop heading', label: 'Sub-heading', type: 'textarea', max: 300, default: 'Browse everything we have in stock.', help: 'A line of text under the title.' },

  { key: 'contact_title', group: 'Contact & footer', label: 'Heading', type: 'text', max: 80, default: 'Get in Touch', help: 'The title of the contact section.' },
  { key: 'contact_text', group: 'Contact & footer', label: 'Intro text', type: 'textarea', max: 300, default: 'Questions about an order or a product? Write to us and we will get back to you.', help: 'A friendly line inviting customers to get in touch.' },
  { key: 'contact_email', group: 'Contact & footer', label: 'Email address', type: 'text', max: 120, default: '', help: 'Customers can click it to email you. Leave empty to hide it.' },
  { key: 'contact_instagram', group: 'Contact & footer', label: 'Instagram name', type: 'text', max: 60, default: '', help: 'Just the name, without the @ (for example: yourstore). Leave empty to hide it.' },
  { key: 'footer_text', group: 'Contact & footer', label: 'Footer line', type: 'text', max: 120, default: '\u00a9 {store}. All rights reserved.', help: 'The small print at the very bottom.' }
];
const BY_KEY = new Map(FIELDS.map((f) => [f.key, f]));
module.exports = { FIELDS, BY_KEY, GROUPS };
