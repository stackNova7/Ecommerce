# ZUNO

**Everything you need.**

A general store for India: many product types, one seller at launch, prices in rupees, delivery by pincode. It uses free services only.

**Status:** the foundation and the catalogue (stages 1 and 2 of 7) run on a laptop. Stage 3 is under way: the cart, delivery areas, saved addresses and coupons work, checkout does not exist yet. Nothing is online yet.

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

Emails are not sent on a laptop. Sign-in codes appear at http://localhost:4321/dev/emails.

To open the admin page, give your email a staff role, then sign in with it:

```sh
npm run staff -- you@example.com owner
```

The owner can then add products with photos, set up departments and upload a spreadsheet at http://localhost:4321/admin. On a laptop, photos are kept in the database.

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
