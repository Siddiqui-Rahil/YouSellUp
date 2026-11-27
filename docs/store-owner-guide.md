# Fresh Fusion — Store Owner Guide

For the person taking over and running the store. It covers daily admin work, the accounts you now own, and Instagram (adding your website link and reading link clicks).

**Store:** https://fresh-fusion-cosmetics.vercel.app  **Admin:** https://fresh-fusion-cosmetics.vercel.app/admin

---

## 1. Logging in to the admin
1. Open `/admin` and log in with the admin email and password you were given.
2. **Change the password** you were handed over, to a long one only you know (a password manager helps). Anyone who has seen the old password can use it.
3. After several wrong attempts the login locks for a while. Wait and try again.
4. Always log out on shared computers.

## 2. Orders (the tab you'll use daily)
- **Orders** lists **paid** orders waiting to ship, with customer name, phone, address and items. Unpaid checkouts never appear here.
- Use the filter for **Unfulfilled / Fulfilled / All**.
- **To ship an order:** pack it, hand it to the courier, then open the order and mark it **fulfilled**. Enter the **courier**, the **tracking number** and an optional note.
  - If the customer gave an email, they automatically receive a **"your order has shipped"** email with those details. It is sent once.
- **Marked by mistake?** Use the undo option. It does not send any email.
- A customer's **order confirmation** email goes out automatically right after payment.

## 3. Products
- **Products & photos:** add or edit a product (name, description, price, category, photos). You can upload several photos and reorder them.
- **Prices:** change prices quickly. Every change is logged under **Activity**.
- **Inventory:** set how many units you have. When stock reaches 0 the product shows as sold out. Stock is held for 5 minutes while a customer pays.
- **Categories:** the filters shown on the shop page (for example Skincare, Makeup). A hidden category, or one with no products, is not shown.
- **Shop order:** drag products to choose the order they appear in.
- **Activity:** history of stock and price changes.

## 4. Delivery charges
- **Delivery** tab: set two charges, one for **Maharashtra + Gujarat** and one for **all other states**. Customers see the amount at checkout. Setting 0 shows "Free".
- Customers whose PIN code the courier doesn't serve can't check out.

## 5. Editing website text and images
- **Site content** tab: change the homepage headline, About text, banner images, contact email and Instagram handle without touching code. Save, then refresh the site.
- Use clear, well-lit photos. Keep images under a few MB.

## 6. Money and refunds (Razorpay)
- Payments are **prepaid only**. Money arrives in your bank account on Razorpay's settlement schedule.
- Check payments in the **Razorpay Dashboard** at https://dashboard.razorpay.com.
- **Refunds:** do them in the Razorpay Dashboard (Transactions, Payments, open the payment, Refund). If a customer paid just as an item sold out, that order is flagged for refund. Refund it, then let them know.
- Keep **auto-capture** switched on so payments aren't left uncaptured.

## 7. Shipping (Delhivery)
- The store checks Delhivery to see if a PIN code can be delivered to. Book the actual pickups and parcels in your Delhivery account. Then enter the tracking number in the admin when you mark the order fulfilled.

## 8. Emails
- Customer emails are sent through **Brevo** (free plan, 300 per day). Log in at https://app.brevo.com to check delivery under **Transactional, Logs**.
- If customers say they didn't get an email, ask them to check spam, then look in the logs.
- The sender address must stay **verified** in Brevo.

## 9. Accounts you now own
Make sure you have your own login for each, with **two-step verification** on.

| Service | What it does |
|---|---|
| **Vercel** | Hosts the website. Holds secret settings (keys and passwords). |
| **GitHub** (`Rahil3/fresh-fusion`) | Stores the website code. |
| **Supabase** | The database: products, orders, customers. |
| **Razorpay** | Takes payments. |
| **Delhivery** | Courier and PIN code checks. |
| **Brevo** | Sends customer emails. |
| **Your domain registrar** (when you buy a domain) | Controls your web address. |

**Handover checklist (for whoever is handing over):**
- [ ] Transfer or invite the new owner to each account above, and confirm their access works.
- [ ] Rotate every secret that was shared in chats or messages: admin password, Razorpay keys, database password, Brevo SMTP key. Update the new values in Vercel, then redeploy.
- [ ] Turn on two-step verification everywhere.
- [ ] Set real product prices, stock, and delivery charges.
- [ ] Place one small real order and check the confirmation email, then mark it shipped and check the shipped email.

## 10. If something looks wrong
| Problem | What to try |
|---|---|
| Customers can't pay | Check the Razorpay dashboard for errors and that keys in Vercel are the live ones. |
| No emails | Brevo Logs, then check the sender is verified. |
| "A server error" on the site | A setting is missing or wrong in Vercel. Check Environment Variables, then redeploy. |
| Admin won't log in | Wait out a lockout. Forgot password: the developer can reset it. |
| Order paid but not shown | Refresh Orders. Check the payment in Razorpay. Late payments can take a moment to appear. |

---

# Instagram

You need a **Professional (Business) account**. It's free and unlocks link insights. Menu names change between app updates, so look for the closest match.

## A. Switch to a Business account (once)
1. **Profile**, then **☰ menu**, then **Settings and privacy**.
2. **Account type and tools**, then **Switch to professional account**.
3. Choose **Business**, pick a category such as *Beauty, Cosmetic & Personal Care*, and finish.

## B. Add your website URL
1. **Profile**, then **Edit profile**.
2. Tap **Links**, then **Add external link**.
3. Paste: `https://fresh-fusion-cosmetics.vercel.app`  (use your own domain later)
4. Give it a title like "Shop Fresh Fusion", then save.

Tips:
- Use the full address starting with `https://`.
- Say "Link in bio" in your captions, since links in captions aren't clickable.
- **Stories:** tap the sticker icon, choose **Link**, paste a product address, and add a label.
- **Product page links** look like `https://fresh-fusion-cosmetics.vercel.app/products/<product-name>`. Open the product on the site and copy the address from the browser.

## C. See link clicks (Instagram dashboard)
1. **Profile**, then **Professional dashboard**.
2. Tap **Insights** (or **Account insights**).
3. Pick a date range at the top, such as 7 or 30 days.
4. Under **Interactions** or **Profile activity**, look for **Link taps** (and **Website taps**).
5. For one story, open it and tap **Insights** to see **Link taps / Sticker taps**.

How to read it:
- **Profile visits** high but **Link taps** low: improve your bio and "Shop here" prompt.
- Check which posts and reels brought the most visits, and make more like those.
- A tap means someone opened the link. It does not mean they bought. Compare with orders in the admin.

## D. Know which orders came from Instagram (optional)
Use this tagged link in your bio:
`https://fresh-fusion-cosmetics.vercel.app/?utm_source=instagram&utm_medium=bio`

The store does not currently record where visitors came from, so the tag has no effect yet. Ask your developer to add visitor analytics if you want that.

## Weekly routine
- [ ] Mark shipped orders fulfilled with tracking numbers.
- [ ] Check stock and prices.
- [ ] Look at Razorpay for any failed or refund-needed payments.
- [ ] Open Instagram **Insights** and note **Link taps**.
- [ ] Post or story at least one product with a link.
