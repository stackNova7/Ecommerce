# ZUNO: product and technical plan

Status: planning finished, nothing built yet. The owner approves each stage before it starts.
How it gets built, step by step: [BUILD_PLAN.md](BUILD_PLAN.md).
Design preview: download `ui-preview.html` and open it in a browser. It is a temporary look; the final design comes after the main part works.

## 1. What we are building

| Decision | Choice |
|---|---|
| Name | ZUNO |
| Tagline | Everything you need. |
| Products | General store, many categories |
| Sellers | Only the owner at launch. The database is ready for other sellers later |
| Market | India only, prices in rupees |
| Business | Not registered yet, so everything runs in test mode until then |
| Budget | ₹0 for every service. Anything that can cost money is marked in section 2 |

**The idea behind the store: no surprises.** The price is final before checkout, the box is photographed before it leaves, and a refund has a date on it.

## 2. What is free and what is not

### Services we will use at ₹0

| Need | Service | Free limit | What happens at the limit |
|---|---|---|---|
| Website and server code | Cloudflare Workers | 100,000 server requests a day, 10 ms of processor time each. Static files are unlimited | Requests fail until the next day. No surprise bill |
| Database | Supabase Postgres, Mumbai | 500 MB, 5 GB traffic a month | The owner chooses whether to upgrade |
| Database connections | Cloudflare Hyperdrive | 100,000 queries a day | Queries fail until the next day |
| Product photos | Cloudinary | 25 credits a month (1 credit is 1 GB storage, 1 GB traffic or 1,000 resizes) | The owner chooses whether to upgrade |
| Email: login codes, order updates | Brevo | 300 a day | Emails wait. At about 4 emails an order, this allows roughly 75 orders a day |
| Payments, test mode | Razorpay | Free | None |
| Bot protection | Cloudflare Turnstile | Unlimited checks | None |
| Code, automatic tests, nightly backup | GitHub | Free plan | Runs stop until the next month |

### Costs that nobody can remove once real selling starts

| Cost | Amount | When |
|---|---|---|
| Razorpay fee | 2% + 18% GST on that fee. On ₹1,000 that is ₹23.60 | Each successful live payment |
| Razorpay KYC fee | ₹199 + tax, according to Razorpay's blog. Its pricing page says setup is ₹0, so check at sign-up | Once |
| Courier | Shiprocket's free plan covers 5 orders a month and shows an average of ₹45 a parcel. The next plan is ₹199 a month | Each parcel |
| Own domain | Yearly price, set by the registrar | Optional for testing. Needed in practice before launch, because order emails from a free address often land in spam |

Razorpay's blog also describes a 0% fee offer for new merchants: 90 days or ₹5 lakh of sales, whichever comes first. The official pricing page does not mention it, so treat it as a bonus and not as part of the budget.

SMS and automated WhatsApp messages cost money, so the plan uses email codes, Google login and a free "chat on WhatsApp" link.

### Why not Vercel, Netlify or Render

- Vercel's free plan is for non-commercial use only.
- Netlify's free plan pauses the whole site when its monthly credits run out, and its free server region is in Ohio.
- Render's free servers sleep after 15 minutes, and its free database is deleted after 30 days.

## 3. Features

### Customer

- Browse by category, filters that fit each category, search that tolerates spelling mistakes
- Product page: photos, options such as size or colour, stock, delivery date, reviews
- Cart that survives closing the browser; guest checkout; login by email code or Google
- Pay by UPI, card, netbanking, wallet or cash on delivery
- Order tracking, cancel before dispatch, returns, refunds, printable invoice
- Wishlist, saved addresses, back-in-stock email, coupons
- English at launch, with Hindi for all buttons and messages

### Admin (owner and staff)

- Products, options, stock, photos, bulk upload from a spreadsheet
- Orders: pack, photograph, print label, dispatch, cancel, refund
- Returns queue with due dates; customers; coupons; delivery charges by pincode
- Reports: sales, best sellers, return reasons, failed payments, low stock
- Roles (owner, packer, support) and a log of who changed what

### Later, only if wanted

Other sellers, seller payouts, subscriptions, a mobile app.

## 4. What makes this store different

These answer complaints that Indian shoppers report most. No full audit of competitors was done, so read this as "commonly missing", not "nobody has it".

| # | Feature | The problem it solves |
|---|---|---|
| 1 | **Final price everywhere.** Enter a pincode once and every price includes tax and delivery. The cash-on-delivery charge is shown up front | 75% of surveyed shoppers often met charges added late (LocalCircles, 77,000 responses, 2025) |
| 2 | **Refund with a date.** Each return shows a due date, the current step and the bank reference. The owner gets an alert before it is late | 51% could not get many returns or refunds processed in the past year (LocalCircles, 85,000+ responses) |
| 3 | **Packed-for-you photo.** The packer photographs the open and sealed box; the customer sees it on the order page | Wrong product was 14.8% of e-commerce complaints to the National Consumer Helpline in 2025 |
| 4 | **Price history on every product.** 90-day chart with the 30-day lowest price | Fake discounts. Showing the 30-day lowest price also becomes law on 1 January 2027 |
| 5 | **Honest return facts.** "4 in 100 returned, mostly because it is smaller than expected" | Helps people avoid the wrong purchase and cuts return costs |
| 6 | **Reviews after 60 days.** Buyers are asked again later: still using it? | First-day reviews say little about quality |
| 7 | **Shared cart.** Send one cart link to family or flatmates; everyone adds items, one person pays | People already do this through screenshots |
| 8 | **My things.** Every purchase with its invoice, warranty end date and a reminder before it ends | Lost bills and missed warranties |
| 9 | **Smart cash on delivery.** Unconfirmed orders get an email link to confirm or switch to UPI before packing | Refused parcels, which cost delivery both ways |

Launch set: 1 to 5 and 9. Features 6, 7 and 8 follow in stage 7.

## 5. Look and feel

The preview shows a premium, dark and very clean style. It is accepted for now. The owner supplies the final design after stages 1 to 4, and stage 5 applies it. Until then the store uses a plain version of this look, built so that it can be swapped without touching how the store works.

Open `ui-preview.html` and use the bar at the bottom to switch screens or see the phone view. It works: change the pincode to 570001, pick a bottle colour, filter the shop, or choose cash on delivery at checkout.

- **Style:** near-black pages, off-white text and buttons, and no decoration. Colour comes only from the product pictures.
- **Signature:** each product is photographed on a background of its own colour, like a green kettle on green. The home page opens with the tagline and a lamp that switches on.
- **Space:** three products in a row and one idea per screen. Prices are large, and always end in "You pay".
- **Font:** Anek, a free family from the Indian type studio Ek Type. It has a matching Hindi version.
- **Home page:** opening picture with pincode, departments, new products, a featured product, what we show after you order, gifts by budget, and company details.
- **Screens in the preview:** home, shop, product, checkout, refund tracker, admin.
- **Screens built in the same style:** cart, login, account, returns, shared cart, policies, and the other admin pages.
- **Movement:** the lamp, gentle picture zoom on hover, and soft picture changes. All of it stops for people who turn animations off.
- **Rules:** works from 360 px wide, usable by keyboard and screen reader, no countdown timers, no pre-ticked boxes, no pop-ups.

The product pictures are 3D images made for this preview at no cost. They are stand-ins: the live store must show real photos of the goods. To keep this look, photograph each product against card or cloth close to its own colour, with one soft light from the side.

## 6. Technical design

```
Phone or laptop
   |
Cloudflare Worker (one app)
   |-- Store pages: Astro, plain fast HTML that Google can read
   |-- Cart, checkout, account, admin: React
   |-- API: Hono (TypeScript)
   |-- Timed jobs: release stock, check payments, send emails
   |
   |--> Supabase Postgres (Mumbai)
   |--> Cloudinary (photos)
   |--> Razorpay (payments, refunds)
   |--> Brevo (email)
   |--> Courier: typed in by hand first, Shiprocket when switched on
```

| Part | Choice | Reason |
|---|---|---|
| Language | TypeScript everywhere | One language for the whole project |
| Store pages | Astro 7 | Little processor time per page, which the free limit demands. |
| Interactive parts | React 19 | Cart, checkout and admin |
| API | Hono 5 | Small, made for this kind of host |
| Database access | Drizzle ORM | Light; checked types and versioned database changes |
| Login | Better Auth | Email code and Google. No passwords to leak |
| Search | Postgres built-in search | No extra service |
| Tests | Vitest and Playwright | Money rules and full purchases are tested on every change |

Next.js is the more common choice. It was left out because Cloudflare's own documentation says server-rendered pages typically need 10 to 20 ms, and the free limit is 10 ms.

### Database

| Group | Tables |
|---|---|
| Catalogue | sellers, categories, category_attributes, products, variants, images, price_history |
| Stock | stock, stock_movements, stock_reservations |
| People | users, sessions, addresses, consents |
| Buying | carts, cart_members, cart_items, coupons, orders, order_items, order_events |
| Money | payments, payment_events, refunds, invoices |
| Delivery | delivery_zones, shipments, packing_photos, returns |
| Trust | reviews, review_followups, warranties, complaints |
| Running it | staff_roles, audit_log, jobs, settings |

- `sellers` starts with one row, the owner. Products already point to it, so a marketplace later needs no rebuild.
- Money is stored in whole paise, never decimals.
- An order keeps its own copy of the price, tax and address, so later edits never change old invoices.

### Payments, step by step

1. The server works out the total from the database. A price sent by the browser is ignored.
2. Stock is held for 15 minutes and a Razorpay order is created.
3. The customer pays on Razorpay's page. Card numbers never touch our server.
4. The server checks Razorpay's signature before marking the order paid.
5. Razorpay also notifies the server directly, so an order is saved even if the customer closes the browser. Repeat notifications are ignored.
6. A timed job compares unpaid orders with Razorpay and fixes any mismatch.
7. If money arrives after stock has run out, the refund starts automatically.

The owner types the Razorpay keys into Cloudflare as secrets. They never go into the code or this repository.

### Safety

- Rate limits and Turnstile on login, checkout and coupons
- Staff roles checked on the server; admin login needs a fresh email code
- Nightly encrypted database backup, because Supabase's free plan has none. Restoring it is tested before launch
- Personal data can be exported and deleted on request

## 7. Rules in India that affect the site

This is a summary for planning, not legal advice. Confirm it with a chartered accountant before launch.

| Rule | What the site does |
|---|---|
| **GST.** Selling goods to another state generally needs GST registration from the first sale. Selling only inside the home state from its own website generally does not, until ₹40 lakh turnover (lower in some states) | A setting limits delivery to the home state. It is turned off after GST registration |
| **Charging GST.** A seller without GST registration may not collect tax (CGST Act, section 32) | Until a GSTIN is entered, prices and invoices show no GST. The "GST included" label in the preview applies only after registration |
| **E-Commerce Amendment Rules 2026**, in force from 1 January 2027 | 30-day lowest price on every discount; legal name, address and grievance officer on every page; yearly dark-pattern self-audit and certificate; complaint copy sent to the customer |
| **Grievances** | Acknowledged within 48 hours and resolved within one month, with a timer in admin |
| **National Consumer Helpline** | Registration is now mandatory for e-commerce businesses. The owner files this one |
| **Country of origin** | Stored on every product; filter for imported goods, required from 1 July 2027 |
| **Data protection (DPDP)**, main duties from May 2027 | Separate, clear consent; export and delete |

## 8. Build stages

Stages 1 to 4 are the main part. Each stage ends with something to open and try, and the next one starts after the owner approves. Tasks and finish checks are in [BUILD_PLAN.md](BUILD_PLAN.md).

| Stage | Result |
|---|---|
| 1. Foundation | Project, database, login, and one product page live on the free host |
| 2. Catalogue | The owner adds products and shoppers find them |
| 3. Cart and checkout | Test orders by UPI, card and cash on delivery |
| 4. Orders | Packing photos, dispatch, cancel, returns, refunds with dates, reports |
| 5. Final design | The owner's design replaces the temporary look |
| 6. Launch readiness | Hindi, policies, accessibility, security, backup and restore, live payments |
| 7. Extras | 60-day reviews, shared cart, My things, Shiprocket |

## 9. What the owner provides

Accounts and setup for each stage are listed in [BUILD_PLAN.md](BUILD_PLAN.md), section 14.

**Before taking real money:**

1. PAN and a bank account. Razorpay has an "Individual/Unregistered" type that does not list a GST certificate. It asks for PAN, bank details and Aadhaar or DigiLocker if automatic KYC fails.
2. A live site with About, Contact, Pricing, Terms, Privacy and Refund pages, which Razorpay checks. The pages are part of stage 6; the owner supplies the real details.
3. GST registration, to deliver outside the home state.
4. National Consumer Helpline registration.
5. A domain, real product photos and stock.

## 10. Risks and open points

| Risk | Plan |
|---|---|
| The free processor limit is tight | Measured in stage 1, before anything depends on it |
| Cloudflare's terms forbid collecting card details on a site using its free services | Cards are entered only on Razorpay's page. Ask Cloudflare to confirm before launch; its terms also change on 15 January 2027 |
| Supabase's free terms do not clearly mention commercial use, and idle projects pause after a week | Regular timed jobs should keep it active, though only the paid plan guarantees that. Confirm with Supabase before launch. The database is standard Postgres, so it can move |
| The name may already be taken as a trade mark or domain | Check both before buying a domain or printing anything. The name is one setting, so it can change |
| Free plans can change | No part depends on one provider's special features more than it must |
| Shiprocket's page does not say whether its free plan includes the API | Courier details can always be typed in by hand |

## Sources

- E-commerce rules: [Khaitan & Co](https://www.khaitanco.com/sites/default/files/2026-09/Ergo_E-Commerce%20Amendment%20Rules_18%20September%202026.pdf), [India Briefing](https://www.india-briefing.com/news/india-ecommerce-amendment-rules-2026-key-changes-47308.html/)
- Shopper complaints: [BW Retail World](https://bwretailworld.com/fmcg/75-of-online-shoppers-report-drip-pricing-says-localcircles), [Lapaas Voice](https://lapaasvoice.com/online-refund-problems-double-51-of-indian-shoppers-struggle-with-returns/), [ClickPost](https://www.clickpost.ai/blog/ecommerce-consumer-complaints-statistics-india)
- Razorpay: [pricing](https://razorpay.com/pricing), [KYC documents](https://razorpay.com/docs/payments/kyc/), [website details](https://razorpay.com/docs/payments/dashboard/account-settings/business-website-details.md), [0% offer](https://razorpay.com/blog/razorpay-0-percent-platform-fee-offer-90-days-new-merchants-2026/)
- GST: [CBIC, Section 24](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter6/section24_v1.00.html), [Cashfree](https://www.cashfree.com/blog/gst-to-sell-online/), [CalcGuru](https://calcguru.in/gst-registration-threshold-20-40-lakh/)
- Data protection: [Taxmann](https://www.taxmann.com/post/blog/analysis-indias-dpdp-act-and-rules/)
- Free plans: [Cloudflare limits](https://developers.cloudflare.com/workers/platform/limits/), [Cloudflare terms](https://www.cloudflare.com/terms/), [Hyperdrive](https://developers.cloudflare.com/hyperdrive/platform/pricing/), [Turnstile](https://developers.cloudflare.com/turnstile/plans/), [Supabase](https://supabase.com/pricing), [Cloudinary](https://cloudinary.com/pricing), [Brevo](https://help.brevo.com/hc/en-us/articles/208580669), [Shiprocket](https://shiprocket.in/pricing/), [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Netlify](https://www.netlify.com/pricing/), [Render](https://render.com/docs/free)
