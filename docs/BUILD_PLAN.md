# ZUNO: build plan

How the store in [PLAN.md](PLAN.md) gets built: order of work, database, payments, tests, and what the owner has to set up. PLAN.md says what the store does and why.

Facts about outside services were checked on 31 December 2026. Sources are at the end.

## 1. Order of work

The working store comes first and the final design comes after it. Stages 1 to 4 are the main part.

| Stage | Result | Depends on |
|---|---|---|
| 1. Foundation | One product page live on the free host, login working | Cloudflare, Supabase and Brevo accounts |
| 2. Catalogue | Owner adds products, shoppers find them | Cloudinary account |
| 3. Cart and checkout | Test orders can be placed and paid | Razorpay account in test mode |
| 4. Orders | An order runs from purchase to delivery, return and refund | Stage 3 |
| 5. Final design | The owner's design replaces the temporary look | The design |
| 6. Launch readiness | Hindi, policies, security, backups, live payments | Business details, domain |
| 7. Extras | 60-day reviews, shared cart, My things, Shiprocket | Real orders |

Each stage ends with something to open and try. The next stage starts only after the owner says yes.

### Keeping the design replaceable

Until stage 5 the store uses a plain version of the dark preview in `ui-preview.html`. These rules let the design change without touching how the store works:

1. Colours, fonts, spacing and corner sizes live in one file, `src/styles/theme.css`.
2. Buttons, fields, cards and dialogs live in `src/components/ui/`. Pages use those and never style their own.
3. Prices, stock, orders and refunds are worked out in `src/domain/`, which contains no screen code.
4. All wording lives in `src/i18n/en.json` and `hi.json`.
5. Automatic tests find things by their label ("Add to cart"), never by position or style, so they keep working after the redesign.

**The design can arrive as** a Figma link, images, or a link to a site with the right feel. The most useful screens are home, shop, product, cart, checkout, order page and admin orders, each for phone and laptop.

## 2. Decisions needed

Work can start with the defaults. They are settings, so changing one later does not need a rebuild.

| Question | Default until answered |
|---|---|
| Home state (delivery stays inside it until GST registration) | Karnataka, from the sample pincodes |
| Delivery charge | ₹49 near, ₹69 for the rest of the state, once per order |
| Cash on delivery | On, ₹30 extra, orders up to ₹10,000 before that charge. The owner changes it in admin, under Delivery |
| Return window | 7 days after delivery |
| Refund due date | Sent within 2 working days after the returned item passes its check. The bank may take 5 to 7 more |
| Unconfirmed cash orders | One reminder half way, cancelled after 48 hours. Changed in the same place |
| Low-stock warning | 5 pieces |

## 3. How the parts fit

```
Browser
  |-- static files (free, unlimited): images, scripts, styles, fonts
  |-- Cloudflare Worker
        |-- store pages  (Astro)
        |-- /api/*       (Hono)
        |-- timed jobs   (every minute, and once a night)
              |-- cached connection -----> Postgres: catalogue pages
              |-- uncached connection ---> Postgres: stock, cart, orders, login
              |-- Razorpay, Brevo, Cloudinary
```

**Two database connections.** Cloudflare's connection service, Hyperdrive, remembers read results for 60 seconds by default. That suits a product page and is dangerous for stock and payments. Catalogue pages use the cached connection. Everything else uses a second one with caching off.

**The 10 ms processor limit.** Waiting for the database does not count, only computing does. So:

- Product pages are the same for every visitor. The browser adds the delivery charge for the shopper's pincode.
- Finished catalogue pages are kept for a minute and handed out as copies, so a busy page is built once and not for each visitor (`src/services/page-store.ts`).
- Admin, checkout and account send a small page. The browser then loads the data from the API. The server checks who is asking both times.
- Cloudflare's "Workers Cache" is not used, because switching it on makes image and script requests count towards the 100,000 a day.

Measured on the owner's laptop on 31 December 2026 with `scripts/processor-time.ts`: 6 to 11 ms for a kept page and 16 to 35 ms for a page built afresh. The figures vary between runs, up to 25 ms for a kept page while other programs were busy. All include about 4 ms for receiving and answering. Opening a database connection is the largest part. Cloudflare allows a page to run over now and then, but not all the time, and its processors differ from the laptop's. The test site decides whether more is needed. Kept pages work only on an own domain, not on the free `workers.dev` address, so the test site shows the slower case.
- Photos upload from the browser straight to Cloudinary, with a signature from the server.
- Spreadsheets are read in the browser and sent in batches of 50 rows.
- Invoices are print-ready pages that the browser saves as PDF.
- Timed jobs do a few items per run.

### Versions

| Tool | Version | Note |
|---|---|---|
| Node.js | 26 LTS | Node 25, installed on the owner's laptop, works but no longer gets updates |
| TypeScript | 6.0 | Astro's checker does not accept version 7 yet |
| Astro / Cloudflare adapter | 7.5 / 15 | |
| React, Hono | 19, 5 | |
| Drizzle ORM, Better Auth | 0.45, 1.7 | |
| Vitest, Playwright | 4, 1.66 | Vitest 5 does not run on Node 25 |
| Cloudflare tool | `cf` 1.4 | Replaces Wrangler. Settings are in `cloudflare.config.ts` |
| Postgres on the laptop | Docker, same main version as Supabase | |

Exact versions are locked in the project.

### Folders

```
src/
  pages/        store pages
  app/          admin, checkout and account screens (React)
  components/   ui/ and shared pieces
  styles/       theme.css
  api/          one file per group of routes
  domain/       price, stock, order, refund and coupon rules
  db/           tables, queries, migrations
  services/     razorpay, brevo, cloudinary, each with a fake version for tests
  jobs/         timed work
  i18n/         en.json, hi.json
tests/          unit, database, browser
docs/
```

### Three copies of the store

| Copy | Database | Payments | Email |
|---|---|---|---|
| Laptop | Docker | Fake, or Razorpay test | Shown on screen, not sent |
| Test site | Supabase project 1 | Razorpay test | Real, to approved addresses only |
| Live site, from stage 6 | Supabase project 2 | Razorpay live | Real |

Supabase's free plan allows two projects, which covers this exactly. The test site hides from search engines and says that orders are not real.

## 4. Database

Money is a whole number of paise. Times are stored in UTC and shown in Indian time. Each table also has an id and created/updated times.

### Catalogue and stock

| Table | Main fields |
|---|---|
| sellers | name, legal name, address, state, GSTIN (empty for now) |
| categories | parent, slug, name in English and Hindi, order |
| category_attributes | category, key, label, type, unit, choices, usable as filter |
| products | seller, category, slug, names, descriptions, attributes, country of origin, HSN code, GST rate, returnable, status (draft, live, archived), search text |
| variants | product, SKU (unique), options such as size and colour, price, MRP, weight |
| images | product, variant, Cloudinary id, description, order |
| price_history | variant, price, from, until |
| stock | variant, on hand, reserved. The database refuses reserved above on hand, or below zero |
| stock_movements | variant, change, reason, order, who |
| stock_alerts | variant, email, sent |

### People and buying

| Table | Main fields |
|---|---|
| users, sessions, accounts, verifications | Managed by Better Auth |
| staff_roles | user, role (owner, packer, support) |
| addresses | user, name, phone, lines, city, state, pincode |
| consents | user or email, purpose, wording shown, given, withdrawn |
| wishlist_items | user, product |
| carts, cart_items | user or browser token (stored hashed), pincode, coupon; variant, quantity |
| coupons, coupon_uses | code, type, value, minimum, cap, dates, limits; order, user |
| orders | number, customer or browser token, email, status, payment method, item total, discount, delivery, cash fee, total, address copy, request key (unique), Razorpay order id (unique), pay by, confirm by, reminder, next check |
| order_items | order, variant, name, options, price, discount share, tax rate and HSN copy, quantity, whether it can be returned. An unpaid or unsent order's pieces are the ones that count as reserved in stock |
| order_events | order, new status, why, which staff member, when |

### Money, delivery and running the store

| Table | Main fields |
|---|---|
| payments | order, Razorpay payment id (unique), amount, status, method, error |
| payment_events | Razorpay event id (unique), type, content, processed |
| refunds | order, payment or return, reason, amount, method, status, due date, sent, with the bank since, Razorpay refund id, bank reference, how often it failed and why |
| invoices | number, order, date, full copy of what was printed, cancelled. One per order counts. The store itself cannot change or delete them |
| credit_notes | number, invoice, return, full copy. The store itself cannot change or delete them |
| counters | last invoice number given out in each financial year. Order numbers need none: they are mixed up on purpose, so they do not show how many orders there are |
| delivery_zones, delivery_prefixes | charge, days, cash allowed; pincode beginning → zone |
| shipments | order (one parcel each), courier, tracking number, link to the courier's page, sent, delivered |
| packing_photos | order, kind (open, sealed), Cloudinary id, who took it |
| returns, return_items, return_events | order, reason, the customer's words and photos, status, answer, courier; item, quantity, condition, money back; new status, when, which staff member |
| reviews | product, version and order that were bought, email, name to show, rating, text, the store's answer, hidden and why. One per person and product |
| complaints, complaint_messages | number, customer, order, topic, answer by, solve by, when both happened; every message of both sides |
| jobs | type, content, run at, attempts, last error, unique key |
| dev_razorpay | Laptop only: what the stand-in for Razorpay remembers |
| audit_log | who, when, what kind of thing, its name, and each detail before and after. The store itself cannot change or delete it |
| settings | name, value |

Shared cart, 60-day review and warranty tables are added in stage 7.

**Closing Supabase's side door.** Supabase can expose tables through its own public web API. That API is switched off, row security is on for every table with no public rules, and the store connects with a role that can only do what it needs.

## 5. Money rules

1. The server always works out the total. The browser sends only product, quantity, pincode and coupon.
2. Total = items − coupon + one delivery charge + cash fee if chosen.
3. A product page shows the price with delivery for buying that item alone. The cart charges delivery once.
4. A coupon applies to items only and is split across them in proportion. Leftover paise go to the largest lines, so the parts always add up.
5. A return refunds what was paid for that item after its coupon share. Delivery and cash fee are refunded when the store is at fault, once for each order, or when the whole order is cancelled before dispatch.
6. No refund can exceed what was paid minus what was already refunded.
7. "Lowest price in 30 days" comes from price_history and appears next to every discount.

**GST wording is a switch.** A seller without GST registration may not collect tax. Until a GSTIN is entered, the store says "Price", with no GST line, and issues a plain invoice. That is the invoice built now. After registration the store says "GST included" and must issue a tax invoice, which is a task of stage 6. The preview's "GST included" label is only right after registration. An accountant should confirm both formats before launch.

## 6. Order, payment and refund flow

### Statuses

```
Online:  awaiting payment → confirmed → packed → shipped → delivered
              └→ expired                               └→ came back undelivered

Cash:    awaiting confirmation → confirmed → packed → shipped → delivered
              └→ cancelled                                  └→ came back undelivered
         paid online before it is packed: goes on as an online order

Before "shipped", any order can be cancelled.

Return:  requested → approved → picked up → being checked → refund due → refunded
              └→ rejected                         └→ sent back to the customer
```

Only listed moves are allowed. Every move writes an order_events row in the same step.

### Placing an online order

1. The browser sends the cart and a one-time request key. Pressing the button twice creates one order.
2. In one database transaction: read prices, reserve stock, create the order.
3. Ask Razorpay to create its order. If that fails, the stock is released and the shopper can retry.
4. The shopper pays in Razorpay's window.
5. The browser returns a signed result. The server checks the signature, the amount and the order.
6. Razorpay also notifies the server directly. The server checks the signature on the untouched message, saves it, answers within 5 seconds and then processes it.
7. Whichever arrives first confirms the order. The second changes nothing.

The browser's result and a notification only say that there is news about a payment. One function (`settlePayment` in `src/db/queries/orders.ts`) decides what it means, and nothing else can confirm an order.

One shopper has one unpaid order at a time. Placing another closes the first and frees its pieces. If the first is paid after all, the store confirms it or sends the money back, as for any late payment.

**On a laptop** the store talks to its own stand-in for Razorpay (`src/api/laptop-razorpay.ts`), with the same addresses, fields and signatures. It answers only in the laptop copy and only while no Razorpay keys are set. Test keys work only on the laptop and the test site, live keys only on the live site. With the wrong kind, checkout stays closed.

### Placing a cash order

1. The shopper chooses cash at checkout and sees the extra charge in the total. It is offered only where the owner allows it, and only up to the limit.
2. The order keeps its pieces, leaves the cart and waits for a confirmation. An email with a link goes out at once.
3. The link opens the order page without signing in. Opening it changes nothing, because mail programs open links by themselves. There the shopper confirms, or pays online without the extra charge.
4. Only the link can confirm. The browser that ordered can pay online or ask for the email again, three times at most.
5. Without an answer there is one reminder half way, and then the order is cancelled and its pieces are free.

The key in the link is worked out from the order and the store's secret (`src/services/order-link.ts`), so it is not stored. It works for 30 days. The page moves it from the address into a cookie, so nobody passes it on by sharing the page. The email leaves out the name and address, because whoever ordered may have typed somebody else's email.

Cash orders keep pieces for days, so one person can have three waiting, and one internet address can place ten in an hour.

### Confirmation email and invoice

1. In the same step in which an order becomes confirmed, it gets its invoice and an email is put in the queue. So a confirmed order without an invoice cannot exist.
2. The email goes out at once when the shopper is on the page, and otherwise within a minute. It has the items, the total, how it is paid, the days of delivery and a link that opens the order and its invoice for 30 days.
3. The invoice page is white paper on the dark page. The browser prints it or saves it as PDF, without the store's menu.
4. Numbers look like `ZN/26-27/000123`. They have no gaps and start again on 1 April, by Indian time. Rule 46 of the CGST Rules asks for this and for at most 16 characters.
5. An invoice is a copy of what was true that day. Later changes to the business, a product or an address do not touch it.
6. A cash order that is paid online after it was confirmed gets a new invoice without the cash charge. The first is marked as cancelled and keeps its number.

The owner types the legal name and address in admin, under Business.

### Packing and sending

1. Admin → Orders lists the orders by what has to be done. "To pack" starts with the oldest and shows by when each should arrive.
2. The packer takes a photo of the open box and one of the closed box, and prints the label and the invoice. Without both photos an order cannot be marked as packed. Only when photo storage is not set up are they not asked for.
3. The label fits 10 × 15 cm and ordinary paper. It says what the courier collects: the amount in cash, or nothing.
4. "Mark as sent" asks for the courier, and for a tracking number and link if there are any. In the same step the pieces leave the stock for good, the stock history notes the sale, and an email to the customer is put in the queue.
5. The owner marks it as delivered. Free courier accounts do not tell the store by themselves.

Packing photos are uploaded as private files. The store checks who is asking and then hands out a link that works for 10 minutes. The customer sees them once the order is packed.

While somebody is paying a cash order online, it cannot be packed, because nobody knows yet what the label should say. Once it is packed, it stays a cash order. If an online payment still arrives, it is sent back.

### Cancelling and sending back

1. Until the parcel leaves, the customer can cancel on the order page, and the owner in admin. In one step the pieces are free, the coupon is given back and the invoice is marked as cancelled. Everything that was paid goes back by itself.
2. For 7 days after delivery the customer can send things back: which ones, how many and why. When something is wrong with them, a few words are needed and photos help. A product can be set so that it only comes back when something is wrong with it.
3. Support or the owner accepts the request or refuses it with a reason. The customer gets an email at each step, and the order page shows how far it is.
4. When the parcel arrives, each item is checked. Good ones go back on sale. Damaged ones are paid back and written off. Refused ones go back to the customer, with a reason.
5. The check works out the refund and writes a credit note for it. It has to be sent within 2 working days. The owner sees it under Refunds and gets one email when less than a day is left.
6. Before the owner sends money or cancels an order, they must have signed in within the last hour.

Photos from customers are private, like packing photos.

### A parcel that nobody took

1. The courier brings the parcel back. The owner opens it and says for each item whether it is good or damaged, then marks the order as come back.
2. In one step the good pieces go back on sale, the damaged ones are written off, the coupon is given back and the invoice is marked as cancelled. The stock history shows all of it.
3. A cash order ends there, because nothing was paid. What was paid online goes back by itself, with the delivery charge.
4. The customer gets an email either way.

### Complaints

1. The link is at the bottom of every page and on every order. A complaint needs a sign-in, so that the copy and the answers go to an email that is really the customer's.
2. The customer gets a number and a copy by email at once. The owner and support get an email too.
3. The law gives 48 hours for a first answer and one month to solve it. Both dates are on the customer's page and in admin. Staff get an email one day before the first is over and three days before the second.
4. Admin → Complaints shows whose turn it is and puts the next deadline first. When an answer needs time, one button says that somebody is working on it.
5. Staff mark a complaint as solved with their last answer. If the customer writes again, it is open again, with at least seven days to solve it.
6. Nobody can answer before they have read the newest message, and no message can be changed afterwards.

### Reviews and return facts

1. Once an order has arrived, its page links to "Write a review", for guests with the emailed link too. Nobody else can write one.
2. Buyers choose the name that is shown. The form starts with the first name. Their email is never shown.
3. A review is shown at once, good or bad. Buying the product again changes the same review and does not add a second one.
4. Staff can answer for everyone to read. Only the owner can hide a review, and only for an insult, personal details, something off topic or an advert. Bad ratings are not a reason. The buyer gets an email with the reason and can change the text, and the owner then looks at it again.
5. The product page says how often a product comes back and mostly why, such as "4 in 100 came back, mostly because it was smaller than expected." It counts pieces that can no longer be sent back, and says nothing before 30 of them are sold. A reason is named only when it is behind more than half of at least three returns.

### Running the store

1. **Reports** show 7, 30 or 90 days or the financial year: what was sold, paid back and left, a chart, best sellers, why things come back, payments that failed, and what is running out. An order counts on the day it was confirmed. Cancelled orders and parcels that nobody accepted are left out, so sold less paid back is what the store keeps.
2. Work that the store tried 8 times, such as an email, is listed there with a button to try again.
3. **Customers** are everyone who bought something. A guest and an account with the same email are one customer. Only the owner can open the list, and the address of a customer's page has an order number in it and never an email.
4. **Staff** are added by email and sign in with a code. A new role works from the next press of a button. Nobody can change their own role, so there is always an owner. A change needs a sign-in within the last hour.
5. **The change log** has who changed a product, department, coupon, delivery area, rule, business detail, role or review, with each detail before and after. Orders, returns and refunds keep their own story on their pages.

### When things go wrong

| Problem | What the store does |
|---|---|
| Browser closes after payment | Razorpay's notification confirms the order |
| Notification is late or lost | A job asks Razorpay about every unpaid order after 5 minutes and again before it expires |
| Same notification arrives twice | The unique event id stops it. The order status check also stops it, because a manual resend carries a new id |
| Notifications arrive in the wrong order | A paid order can never go back to unpaid |
| Two people buy the last piece | The database lets one reserve it. The other sees that the stock changed before paying |
| Payment arrives after the 15-minute hold | Stock is reserved again if available, otherwise a full refund starts automatically |
| An order is paid twice | The second payment is refunded automatically |
| Razorpay does not answer when an order is due to close | The pieces are kept for up to 15 minutes more, then the order closes |
| Razorpay's window goes away without telling the page | The page notices and opens the order, where it can be paid |
| Paid amount does not match | The order is held and the owner is alerted |
| The confirmation email cannot be sent | It is tried 8 times over a day. The shopper can ask for it again or pay online |
| The email about a confirmed order cannot be sent | It is tried 8 times over a day. The order page and its invoice are there in any case |
| Nobody confirms a cash order | One reminder, then it is cancelled and its pieces and coupon are given back |
| A cash order is paid online after it was confirmed | It becomes a paid order without the cash charge, so the courier asks for nothing |
| A cash order is paid online after nobody confirmed it in time | As for any late payment: confirmed if the pieces are there, otherwise paid back |
| A payment arrives after the customer or the store cancelled the order | It is sent back |
| The customer cancels while the parcel is being sent | The first press counts. The second is told that the order has changed |
| Two requests ask for the same item to go back | The first counts. Nothing comes back more often than it was bought |
| A cash order is paid online after it was packed | The label already asks for cash, so the online payment is sent back |
| Two staff members press the same button | The first press counts. The second is told that the order has changed |
| A tracking number was typed wrongly | It can be corrected until the order is delivered |
| Nobody takes the parcel | The pieces are checked and sold again or written off. What was paid online goes back |
| The customer of a cash order does not type a UPI ID | The return shows where to type it, and there is one reminder by email. The days for the refund count from when the store has the ID |
| The UPI ID does not work | The owner says so, and the customer is asked by email to type it again |
| The owner types the same UPI reference for two refunds | The second is refused, because each payment has its own number |
| Two staff members answer a complaint at the same time | The first answer counts. The second is asked to read the newest message first |
| Refund fails at Razorpay, at once or days later | It returns to the owner's list with its due date unchanged, and the owner gets an email |
| Razorpay switches off notifications after 24 hours of failures | The 5-minute job still confirms orders, and the owner gets an email |

### Refunds

- **Paid online:** sent through Razorpay to the original method. Razorpay says 5 to 7 working days. The order page shows the date it must be sent, the expected arrival and the bank reference. Razorpay tells the store when the bank has the money. If it says nothing, the store asks.
- **Cash on delivery:** Razorpay cannot return money it never received. After the check the customer types a UPI ID on the order page. The owner opens it under Refunds, pays from their own UPI app and types in the 12 digits of that payment, which the customer then sees. The UPI ID is stored encrypted, only the owner can open it, and it is deleted 30 days after the refund.

## 7. Timed jobs

Work that must not be lost, such as an email or a refund, is saved in the jobs table together with the order change that caused it. A failed job retries with longer gaps. After 8 failures it is listed under Reports in admin, and for a refund or a notification from Razorpay the owner gets an email too.

| When | Job |
|---|---|
| Every minute | Ask Razorpay about each unpaid order 5 minutes after it was placed, then every 5 minutes, then when its time is up; the same for cash orders someone tried to pay online; remind of and cancel unconfirmed cash orders; free the pieces of closed orders; run waiting jobs |
| Every hour | Warn of refunds near their due date, ask Razorpay where sent refunds are, remind customers who have not typed a UPI ID; complaints near their deadline |
| Every night | Close old carts, delete unpaid orders after 90 days, delete expired codes and UPI IDs, low-stock email, compare the day's payments with Razorpay |

The free plan allows 5 timers per account. This uses 2, and the code decides what is due.

**Email limit.** Brevo's free plan sends 300 a day. Login codes and order confirmations go first, and 100 a day are kept for login codes. Other emails wait for the next day if needed.

## 8. API

| Group | Routes | Who |
|---|---|---|
| Catalogue | products, product, categories, search, delivery check by pincode | Everyone |
| Cart | read, add, change, remove, coupon | Browser token or user |
| Login | send code, check code, Google, log out | Everyone, rate limited |
| Checkout | quote, place order, payment result | Everyone, Turnstile |
| Razorpay | notifications | Razorpay, by signature |
| Orders | list, read, packing photo, cancel, start return with photos, confirm cash order, pay it online instead, send its email again, invoice | Owner of the order, or a guest with an emailed code or link |
| Account | addresses, wishlist, export data, delete account | User |
| Complaints | create, read, write again | Signed-in customer |
| Reviews | write, change, delete | Owner of an order that has arrived, or a guest with its emailed link |
| Admin | products, stock, orders, packing photos, shipments, returns, refunds, coupons, delivery zones, reviews, business, customers, reports, staff, settings, log | Staff, by role |

Every input is checked against a Zod schema. Errors return a short code and a message written for the shopper.

| Role | Can do |
|---|---|
| Owner | Everything |
| Packer | See orders that are to be packed or on their way, find one by its number, add photos, mark packed and shipped. No emails, refunds, price changes or customer lists |
| Support | Find and read orders, handle returns and complaints, answer reviews. Cannot pack, hide reviews, cancel orders, send refunds or change prices |

## 9. Stages in detail

### Stage 1: Foundation

- [x] Project setup, formatting, type checks, tests on every push
- [x] Catalogue, stock and user tables, with sample products
- [x] Theme file, basic components, page frame
- [x] Product page read from the database, with pincode and final price
- [x] Login by email code, owner role, an admin page only staff can open
- [ ] Test site online (needs the owner's Cloudflare, Supabase and Brevo accounts)

**Done when:** the test site shows a product from Supabase, a non-staff user cannot open admin, and 500 page loads stay under 10 ms of processor time. If they do not, product pages are built ahead as static files and refreshed when a product changes.

### Stage 2: Catalogue

- [x] Categories with their own filters, plus country of origin
- [x] Admin: add and edit products, options, stock, photos; spreadsheet upload with a list of row errors
- [x] Shop page: filters, sorting, pages of results
- [x] Search that forgives spelling mistakes
- [x] Price history chart and 30-day lowest price
- [x] Wishlist, back-in-stock email, Google login, "chat on WhatsApp" link

**Done when:** the owner adds a product with two options and photos from a phone and finds it by search, and a 200-row spreadsheet imports correctly. Both are tested in Chrome at phone and laptop size on every full test run.

**Still to try with the real services:** photo upload to Cloudinary, Google login and real back-in-stock emails, once the owner's accounts exist, and adding a product on a real phone.

### Stage 3: Cart and checkout

- [x] Cart for guests and users, merged at login
- [x] Delivery zones by pincode with an admin screen, home-state limit, saved addresses
- [x] Coupons
- [x] Checkout, Razorpay test payments, notifications, unpaid-order check
- [x] Cash on delivery with an email link to confirm or switch to UPI
- [x] Order confirmation email and invoice page

**Done when:** every row in "When things go wrong" has a passing test, except refund failure, which belongs to stage 4.

**Still to try with the real service:** a payment, a failure, a notification and a refund in Razorpay's test mode, once the owner's account exists. Until now only its window has been opened and its refusal of a made-up key read.

### Stage 4: Orders

- [x] Admin order queue: pack, photograph, print label, dispatch
- [x] Customer order page with tracking and packing photos, for guests too
- [x] Cancel, return, inspection, refund with due date
- [x] Manual UPI refunds for cash orders
- [x] Undelivered cash orders back into stock
- [x] Complaints with deadlines
- [x] Reviews from verified buyers, and return facts on the product page once there are enough orders
- [x] Customers, staff roles, reports and the change log

**Done when:** one online order and one cash order each go from purchase to refund through the screens only, and stock and money add up at the end.

**Still to try with the real service:** private photos at Cloudinary, once the owner's account exists. The signature is tested against Cloudinary's published rules, but it is not confirmed that the free plan allows private photos.

### Stage 5: Final design

- [ ] Agree screens from the owner's design
- [ ] Replace theme and components, then adjust each page
- [ ] Compare each screen with the design on phone and laptop

**Done when:** the owner approves every screen and all earlier tests still pass.

### Stage 6: Launch readiness

- [ ] Hindi for all buttons and messages, read by a Hindi speaker
- [ ] Policy pages, company and grievance details on every page, dark-pattern self-check
- [ ] Business name and address filled in before the first real order, because every invoice keeps what they were
- [ ] After GST registration only: GST number, a tax rate for each product and the tax invoice
- [ ] Keyboard, screen reader and contrast checks
- [ ] Security review; data export and deletion
- [ ] Nightly encrypted backup, and one full restore
- [ ] Live database, domain, live Razorpay keys, one small real purchase and refund by the owner

**Done when:** the launch checklist passes and the owner decides to open.

### Stage 7: Extras

60-day reviews, shared cart, My things with warranty reminders, Shiprocket.

## 10. Tests

| Type | Covers |
|---|---|
| Rules | Totals, coupon splits, refunds, delivery zones, due dates, allowed status moves. Includes random carts that check the parts always equal the total |
| Database | 20 buyers competing for the last piece, double-pressed buttons, repeated notifications, staff permissions |
| Browser | Buy online, buy with cash, print an invoice, pack and send, cancel, return, add a product. Phone and laptop sizes |
| Limits | Processor time per page, page weight, database queries per page |

Rule and database tests run on every push. Browser tests run at the end of each stage and before each release. Tests use fake payment, email and photo services, so they never use up the free limits.

## 11. Security

- Login codes are stored hashed, last 5 minutes and allow 3 tries
- Rate limits on login, coupons, checkout and order lookup. Cloudflare's free rate counter is approximate, so login codes also have an exact limit in the database
- Staff must log in again after 12 hours, and before a refund or a role change
- Guests open an order with an emailed code or the link in its email, never with the order number alone
- Packing photos are private and open through short-lived links
- Secret keys are typed by the owner directly into Cloudflare. They never go into code, chat or GitHub

| Secret | From | Stage |
|---|---|---|
| Database address | Supabase | 1 |
| Login secret | Generated during setup | 1 |
| Turnstile secret | Cloudflare | 1 |
| Email key | Brevo | 1 |
| Google login id and secret | Google Cloud | 2 |
| Photo key and secret | Cloudinary | 2 |
| Payment key, secret and notification secret | Razorpay | 3 |

## 12. Free limits in practice

Estimates, assuming 10 server requests and 20 database queries per visit:

| Limit | Allows about |
|---|---|
| 100,000 requests a day | 10,000 visits a day |
| 100,000 database queries a day | 5,000 visits a day. **This one is reached first** |
| 300 emails a day | 75 orders a day |
| 25 Cloudinary credits a month | 25 GB of photo traffic if nothing else is used. Photos come in 3 fixed sizes to save credits |
| 500 MB database | Far more than a new store needs. Admin shows the size and warns at 70% |

Admin shows daily use, so a limit is seen before it is reached.

**Supabase pauses free projects with low activity over 7 days.** A few requests a day are usually enough to prevent it, and the every-minute job makes more than that. Supabase guarantees no pausing only on its paid plan.

## 13. Repository

- **Private is recommended.** It will hold business code, and nightly backups are stored with it. Backups are encrypted, but files stored by a public repository's jobs can be downloaded by other GitHub users.
- A private repository on the free plan gets about 2,000 minutes of automatic runs a month and 500 MB of storage. Backups are kept for 14 days.
- Every finished change goes straight to `main` in the owner's name. The tests run on GitHub after each push.
- Never committed: secret keys, customer data, backups, real invoices.

## 14. Setup for the owner

**Before stage 1**

1. Create an empty private repository on GitHub, with no README or licence.
2. Install Node.js 26 LTS from nodejs.org. Docker is already installed and must be running.
3. Create free accounts at Cloudflare and Supabase. In Supabase, create a project in the Mumbai region.
4. Create a free Brevo account, for login codes.

**Before stage 2:** Cloudinary account, Google Cloud project for Google login, 5 to 10 real products with photos if available.

**Before real test payments (stage 3 works without them):** a free Razorpay account in test mode.

1. In its dashboard, make test keys. They start with `rzp_test_`.
2. For the test site, add a webhook with the address `https://<test site>/api/razorpay/notifications`, a secret of your own, and the events `payment.captured`, `payment.failed` and `order.paid`.
3. Give the store `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and `RAZORPAY_WEBHOOK_SECRET`: in Cloudflare for the test site, in `.dev.vars` on a laptop. Never in the code, in a chat or on GitHub.

The store asks for automatic capture with every order, so that dashboard setting does not matter.

**Before stage 6:** domain, legal name and address, grievance officer, PAN and bank details for Razorpay, GST decision, National Consumer Helpline registration.

## 15. Still to confirm

| Question | Ask | By |
|---|---|---|
| Whether ZUNO is free to use as a store name and trade mark | Trade mark register or attorney | Before buying a domain |
| Invoice format with and without GST registration | Accountant | Stage 6 |
| Whether selling is allowed on the free plan, and its new terms from 15 January 2027 | Cloudflare | Stage 6 |
| Whether commercial use is allowed on the free plan | Supabase | Stage 6 |
| One-time KYC fee, and whether the payment fee is returned on refunds | Razorpay | Stage 6 |
| Whether the free plan includes the API | Shiprocket | Stage 7 |

## Sources

- Cloudflare: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [query caching](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/), [Hyperdrive pricing](https://developers.cloudflare.com/hyperdrive/platform/pricing/), [Supabase connection](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/supabase/), [rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
- Razorpay: [checkout steps](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps), [notification rules](https://razorpay.com/docs/webhooks/best-practices), [notification checks](https://razorpay.com/docs/webhooks/validate-test), [refunds](https://razorpay.com/docs/api/refunds/entity)
- Supabase: [free projects](https://supabase.com/docs/guides/platform/billing-on-supabase), [pausing](https://supabase.com/docs/guides/platform/free-project-pausing)
- Invoices: [CBIC, CGST Rules, rule 46](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule46_v1.00.html)
- Tax: [CBIC, CGST Act, section 32](https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_CGST_act/active/chapter7/section32_v1.00.html)
- Others: [Node.js releases](https://nodejs.org/en/about/previous-releases), [Better Auth email codes](https://www.better-auth.com/docs/plugins/email-otp), [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
