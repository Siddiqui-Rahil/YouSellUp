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
    title: 'Editing the homepage text and images',
    html: `
      <ul>
        <li>Open <strong>Site content</strong>. Change the text and press <strong>Save text</strong>. Images save as soon as you upload them.</li>
        <li>Clear a text box (or press <strong>Use built-in image</strong>) to go back to the original.</li>
        <li>Use clear, well-lit photos under a few MB.</li>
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
