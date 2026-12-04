// ---------- Admin → Guide tab ----------
// Plain-language how-to for running the store from /admin. Static text (no
// data from the server). js/admin.js shows it when the "Guide" tab is opened.
// To change the guide, edit the sections below: each is { title, html }.
window.ffAdminGuide = [
  {
    title: 'Getting started: what each tab does',
    html: `
      <ul>
        <li><strong>Home</strong> – how your store is doing, and what to do next.</li>
        <li><strong>Orders</strong> – paid orders waiting to be shipped (and ones flagged for a refund).</li>
        <li><strong>Products</strong> – add, edit, hide or delete products, upload photos, add variants.</li>
        <li><strong>Stock</strong> – how many units you have of each product or variant.</li>
        <li><strong>Prices</strong> – change prices, one by one or many at once.</li>
        <li><strong>Categories</strong> – the filter buttons above the products in the shop.</li>
        <li><strong>Arrange products</strong> – drag products to choose the order they appear in the shop.</li>
        <li><strong>Store Design</strong> – the banner, how categories look and where they go, and where “About us” sits.</li>
        <li><strong>Themes</strong> – choose how your store looks.</li>
        <li><strong>Homepage content</strong> – the homepage words and pictures, your logo and your colour.</li>
        <li><strong>Store settings</strong> – your store name and address, payments, delivery check and emails.</li>
        <li><strong>Delivery charges</strong> – what customers pay for delivery.</li>
        <li><strong>History</strong> – a record of every stock and price change.</li>
      </ul>
      <p>While something is saving you'll see a spinner over the page. Wait for it to disappear and for the green message at the bottom.</p>`
  },
  {
    title: 'Shipping an order',
    html: `
      <ol>
        <li>Open <strong>Orders</strong>. By default you see orders that are paid but not shipped.</li>
        <li>Pack the items using the name, phone, address and items shown on the order.</li>
        <li>Hand the parcel to the courier and note the tracking number.</li>
        <li>On the order, type the <strong>courier</strong>, <strong>tracking number</strong> and an optional note, then press <strong>Mark as fulfilled</strong>.</li>
      </ol>
      <p>If the customer gave an email, they are emailed automatically that the order has shipped, with the tracking details (once only). Pressed it by mistake? Use <strong>Undo</strong>.</p>
      <p>An order marked <strong>Refund needed</strong> was paid just after the item sold out. Do not ship it; refund it in the Razorpay dashboard and let the customer know.</p>`
  },
  {
    title: 'Adding a new product',
    html: `
      <ol>
        <li>Go to <strong>Products &amp; photos</strong> and press <strong>+ Add product</strong>.</li>
        <li>Fill in the <strong>Name</strong> and <strong>Price</strong> (required). Set the <strong>Starting stock</strong> (how many you have).</li>
        <li>Optional: <strong>Size tag</strong> (for example <em>100 ml</em>), colour, categories and a description.</li>
        <li>Pick photos. A crop window opens for each one; crop it square, or use the original. The first photo is the cover.</li>
        <li>Press <strong>Create product</strong>. It goes live straight away at the top of the shop.</li>
      </ol>
      <p>To change anything later, open the product in the list, edit, and press <strong>Save changes</strong>. Untick <strong>Visible in the shop</strong> to hide a product without deleting it.</p>`
  },
  {
    title: 'Photos',
    html: `
      <ul>
        <li>Open a product, then <strong>+ Add photos</strong>. Up to 10 per product; JPG, PNG or WebP.</li>
        <li>Use the arrows (◀ ▶) to reorder. The first photo is the cover shown in the shop.</li>
        <li>✂ re-crops a photo. ✕ deletes it.</li>
        <li>Very large photos are saved at slightly lower quality to fit; you'll be told when that happens.</li>
      </ul>`
  },
  {
    title: 'Variants (sizes, shades)',
    html: `
      <p>A variant is a copy of a product that differs only by <strong>title</strong>, <strong>tag</strong> and <strong>price</strong>. Each variant is a full product of its own: its own page, shop card, photos and stock.</p>
      <ol>
        <li>Open the original product and give it a <strong>Size tag</strong> (for example <em>100 ml</em>). Press <strong>Save changes</strong>.</li>
        <li>Press <strong>+ Add variant</strong>.</li>
        <li>Enter the variant's <strong>Title</strong>, <strong>Tag</strong> (for example <em>200 ml</em>; it must be different from the others), <strong>Price</strong> and, if you have it, <strong>Starting stock</strong>.</li>
        <li>Press <strong>Create variant</strong>.</li>
      </ol>
      <p>In <strong>Products &amp; photos</strong>, variants are gathered in one outlined box titled <em>Variants: &lt;group name&gt;</em>, and each one carries a <em>Variant · tag</em> badge (the same badge appears in Inventory and Prices). To link existing products as variants, give them the same <strong>Group</strong> name and their own tags.</p>
      <p>On the shop page each variant has its own card, with its tags shown as small links. On every variant's product page the tags appear under the price as <strong>Options</strong>; shoppers click a tag to open that variant.</p>
      <p>Photos and description are copied when the variant is created. Change them afterwards like any other product. A new variant with 0 stock shows as sold out until you add stock under <strong>Inventory</strong>.</p>`
  },
  {
    title: 'Stock (Inventory)',
    html: `
      <ul>
        <li><strong>On shelf</strong> is what you physically have. <strong>Reserved</strong> is held for payments in progress (released after 5 minutes if unpaid). <strong>Available</strong> is what customers can buy.</li>
        <li>Type a number and press <strong>Add</strong> (received more), <strong>Reduce</strong> (damaged or sold elsewhere) or <strong>Set to</strong> (an exact count).</li>
        <li>At 0 available the product shows <strong>Sold out</strong> with a Notify Me button.</li>
        <li>Optional: type a note first; it appears in <strong>Activity</strong>.</li>
      </ul>`
  },
  {
    title: 'Changing prices',
    html: `
      <ul>
        <li>For one product: <strong>Products &amp; photos</strong>, open it, change <strong>Price</strong>, <strong>Save changes</strong>.</li>
        <li>For many: use the <strong>Prices</strong> tab. Edit the boxes, or use <strong>Change many at once</strong> (for example increase everything by 10%), check the highlighted rows, then press <strong>Save</strong>.</li>
        <li>Shoppers see the new price immediately, including items already in their carts. A payment that has already started keeps the price it began with.</li>
        <li>Every change is logged under <strong>Activity</strong>.</li>
      </ul>`
  },
  {
    title: 'Categories and shop order',
    html: `
      <ul>
        <li><strong>Categories</strong> are the filter buttons above the products. Add, rename, hide, reorder or delete them. Deleting a category keeps its products.</li>
        <li>Tick a product's categories on its card under <strong>Products &amp; photos</strong>. A product can be in several.</li>
        <li>A category appears in the shop only if it is visible and has at least one product.</li>
        <li><strong>Shop order</strong>: drag products up or down; the first is shown first in the shop.</li>
      </ul>`
  },
  {
    title: 'Delivery charges',
    html: `
      <ul>
        <li>Open <strong>Delivery</strong>. Set one charge for <strong>Maharashtra &amp; Gujarat</strong> and one for <strong>all other states</strong>. Enter <strong>0</strong> for free delivery.</li>
        <li>One charge is added per order (not per item), based on the state of the delivery PIN code.</li>
        <li>Changes apply to new checkouts straight away; orders already paid keep their charge.</li>
        <li>Customers whose PIN code the courier can't deliver to can't check out.</li>
      </ul>`
  },
  {
    title: 'Store Design: banner, categories, products per row, About us',
    html: `
      <p>Open <strong>Design → Store Design</strong>. Click an option and the preview beside it changes. Nothing is live until you press <strong>Save store design</strong>.</p>
      <ul>
        <li><strong>Banner.</strong> <em>Big banner</em> shows your banner pictures full height. <em>Short banner</em> is slimmer so products show sooner. <em>No banner</em> removes it, and the page starts with categories or products.</li>
        <li><strong>Darkness over the pictures.</strong> Makes the banner text easier to read. Pick <em>None</em> if your picture is already dark.</li>
        <li><strong>Fade between banner pictures.</strong> On: pictures take turns. Off: only the first picture shows.</li>
        <li><strong>Show the headline and button on the banner.</strong> Turn off for a picture-only banner.</li>
        <li><strong>Where a click on the banner goes.</strong> Optional. Type a shop address such as <em>/?category=skincare</em>, or a full web address.</li>
        <li><strong>Show categories on my homepage.</strong> Off hides the category block completely.</li>
        <li><strong>How categories look.</strong> <em>Buttons</em> (small buttons in a row), <em>Picture tiles</em> (a big picture each), <em>Round pictures</em> (up to 4 in a line on a phone, extras wrap to a centred line below), <em>Dropdown list</em> (one menu, best for many categories).</li>
        <li><strong>Where categories go.</strong> Below the banner, above the products, or below the products.</li>
        <li><strong>Products per row.</strong> Set it separately for phones (1–4, usually 2) and computers (1–4, usually 4). Three or four on a phone make small cards.</li>
        <li><strong>Where “About us” goes.</strong> Right under the banner, above the products, below the products, or at the very end of the page.</li>
        <li><strong>Show or hide.</strong> Switch off the About us section, the “Our products” heading or the contact section.</li>
      </ul>
      <p>The words and pictures inside these sections are edited under <strong>Homepage content</strong>.</p>`
  },
  {
    title: 'Themes: colours, fonts and card style',
    html: `
      <ul>
        <li>Open <strong>Design → Themes</strong> and click a theme to try it. The preview shows your own store. Use <strong>Phone</strong> to see it on a phone.</li>
        <li><strong>Accent colour</strong> – buttons, prices and highlights.</li>
        <li><strong>Heading font / Body font</strong> – the lettering for titles and for everything else.</li>
        <li><strong>Announcement</strong> – one line shown above the header, for example “Free delivery this week”. Leave it empty to hide it.</li>
        <li><strong>Product card style</strong> – Filled, Flat or Outlined.</li>
        <li><strong>Corner roundness</strong> – from square to very round.</li>
        <li><strong>Badges</strong> – the small “In stock” label on products.</li>
        <li>Press <strong>Save draft</strong> to keep your changes private, and <strong>Publish</strong> to make them live. <strong>Go back</strong> restores the previous published look.</li>
        <li>Choosing a different theme clears your customisations on the Themes page. Your Store Design choices are kept.</li>
      </ul>`
  },
  {
    title: 'Homepage content: every text and picture box',
    html: `
      <p>Open <strong>Design → Homepage content</strong>. A live preview sits beside the boxes. Press <strong>Save text</strong> for words; pictures save when you upload them. Clear a box to go back to the original.</p>
      <ul>
        <li><strong>Logo &amp; colour:</strong> <em>Logo</em> (a PNG with a clear background works best; it replaces the store name in the header), <em>Browser tab icon</em> (the tiny picture on the tab, a square image), <em>Accent colour</em>.</li>
        <li><strong>Top banner:</strong> up to 4 <em>Banner pictures</em> (wide photos, 1600 pixels across or more), the <em>Headline</em>, <em>Sub-headline</em> and <em>Button text</em>.</li>
        <li><strong>About us:</strong> <em>Photo</em> (square, shown in a circle), <em>Heading</em>, <em>Your story</em> and <em>Button text</em>.</li>
        <li><strong>Shop heading:</strong> the title and sub-heading above your products.</li>
        <li><strong>Contact &amp; footer:</strong> intro text, <em>Email address</em> (customers can click it), <em>Instagram name</em> (without the @), and the <em>Footer line</em>.</li>
      </ul>`
  },
  {
    title: 'Store settings: name, payments, delivery check and emails',
    html: `
      <ul>
        <li><strong>Your store.</strong> The name customers see and your store’s web address. <em>Your own domain</em> is optional: add it, then add the DNS record your domain seller shows you.</li>
        <li><strong>Payments (important).</strong> Customers pay into <strong>your own Razorpay account</strong>. Paste your <em>Key ID</em> and <em>Key secret</em> (Razorpay shows the secret only once, so copy it then), press <strong>Save</strong>, then <strong>Test connection</strong>. Until this works your store cannot take orders.</li>
        <li><strong>Webhook (recommended).</strong> In Razorpay → Settings → Webhooks, add the address shown here and choose the payment events listed. Paste the secret you chose into <em>Webhook secret</em>. It confirms an order even if a customer closes the page after paying.</li>
        <li><strong>Delivery.</strong> Connect your courier to check that a PIN code can be delivered to. Delivery prices are on the <strong>Delivery charges</strong> tab.</li>
        <li><strong>Order emails.</strong> Customers get a confirmation and a tracking email. To send from your own address, add the email server details from your email provider (a free Brevo account works).</li>
        <li><strong>Home page of this site.</strong> Choose which store opens on the site’s main address.</li>
        <li><strong>Delete everything.</strong> Wipes products, photos, orders and homepage content so you can start again. Logins are kept. It asks for your store name and password first. Download a backup before you use it.</li>
      </ul>`
  },
  {
    title: 'Deleting vs hiding',
    html: `
      <ul>
        <li><strong>Hide</strong> (untick <em>Visible in the shop</em>) takes a product off the shop but keeps everything. You can bring it back any time.</li>
        <li><strong>Delete</strong> removes the product, its photos and stock record for good. Past orders keep their own record of what was bought.</li>
        <li>If units are held for a payment in progress, deleting is blocked for a few minutes. Hide it instead, or try again shortly.</li>
        <li>Deleting a variant does not affect the other variants.</li>
      </ul>`
  },
  {
    title: 'Money, refunds and emails',
    html: `
      <ul>
        <li>Payments are prepaid only (Razorpay). Check them, and issue refunds, in the Razorpay dashboard (Transactions, Payments, open the payment, Refund).</li>
        <li>Customers get an order confirmation email after payment, and a shipped email when you mark the order fulfilled. Both only go out if they gave an email address.</li>
        <li>If a customer says they got no email, ask them to check spam.</li>
      </ul>`
  },
  {
    title: 'If something looks wrong',
    html: `
      <ul>
        <li><strong>A change doesn't show in the shop:</strong> refresh the shop page (hard refresh: Ctrl/Cmd + Shift + R).</li>
        <li><strong>Product is missing from the shop:</strong> check it is <em>Visible</em>, and that its category isn't hidden if you're filtering by it.</li>
        <li><strong>Shows "Sold out":</strong> check <strong>Inventory</strong>; available stock must be above 0.</li>
        <li><strong>Order paid but not listed:</strong> refresh <strong>Orders</strong>; late payments can take a moment to appear.</li>
        <li><strong>A red message appears when saving:</strong> read it. It says what to fix (for example a missing tag or price).</li>
      </ul>`
  }
];
