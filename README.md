# ZUNO

**Everything you need.**

A general store for India: many product types, one seller at launch, prices in rupees, delivery by pincode. It uses free services only.

**Status:** the foundation and the catalogue (stages 1 and 2 of 7) run on a laptop. So does stage 3, from the cart to the invoice, with a stand-in for Razorpay. Of stage 4, orders can be packed, sent, cancelled, returned and paid back, online or by UPI for cash orders. Customers can complain, and the store sees by when it has to answer. Buyers can review what has arrived. Nothing is online yet.

| File                                         | What it holds                                                  |
| -------------------------------------------- | -------------------------------------------------------------- |
| [docs/PLAN.md](docs/PLAN.md)                 | What the store does, free limits, costs and legal rules        |
| [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md)     | Build stages, database, payments, tests and setup              |
| [docs/ui-preview.html](docs/ui-preview.html) | Temporary design preview. Download it and open it in a browser |

Products, prices and pictures are samples.

## Run it on a laptop

You need [Node.js 24 or newer](https://nodejs.org), [Docker Desktop](https://www.docker.com/products/docker-desktop/) running, and Chrome for the browser tests.

```sh
npm install
npm run setup   # starts the database, adds tables and sample products
npm run dev     # opens the store at http://localhost:4321
```

Emails are not sent on a laptop. Sign-in codes, order news and the links that confirm cash orders appear at http://localhost:4321/dev/emails.

Payments use a test window that belongs to the store, and no money moves. It can pay, let a payment fail or be closed. An order that is not paid within 15 minutes is closed and its pieces are free again.

To try Razorpay's own test window instead, put your test keys in `.dev.vars` (the names are in `.dev.vars.example`) and start the store again. Razorpay cannot send notifications to a laptop, so there the store asks Razorpay itself. Keep the keys out of the code, chats and GitHub.

To open the admin page, give your email a staff role, then sign in with it:

```sh
npm run staff -- you@example.com owner
```

Orders is where staff pack and send: take a photo of the open and the closed box, print the label, type in the courier. `packer` and `support` are the other two roles. Packers see only what is to be packed or on its way. Support reads orders and handles returns.

Customers cancel or send things back on the page of their order. Returns holds their requests, and Refunds the money that the owner has to send.

Under Business, type the legal name and address that invoices and labels show. The owner can also add products with photos, set up departments and upload a spreadsheet at http://localhost:4321/admin. On a laptop, photos are kept in the database.

## Commands

| Command                | What it does                                        |
| ---------------------- | --------------------------------------------------- |
| `npm test`             | Tests the rules, the database and sign-in           |
| `npm run test:browser` | Tests the whole journey in Chrome, laptop and phone |
| `npm run check`        | Checks types and formatting                         |
| `npm run format`       | Fixes formatting                                    |
| `npm run db:generate`  | Writes a migration after `src/db/schema.ts` changes |
| `npm run db:migrate`   | Applies migrations                                  |

## Folders

| Folder           | What it holds                                         |
| ---------------- | ----------------------------------------------------- |
| `src/domain`     | Rules for money, delivery and stock, with no database |
| `src/db`         | Tables, migrations and queries                        |
| `src/api`        | The store's API                                       |
| `src/auth`       | Sign-in and staff access                              |
| `src/services`   | Email and other outside services                      |
| `src/pages`      | Pages                                                 |
| `src/components` | Parts of pages                                        |
| `src/styles`     | The look. The final design replaces it in stage 5     |
| `src/i18n`       | All wording                                           |
