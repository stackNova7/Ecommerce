import { expect, type Page } from '@playwright/test';
import { connect } from '../../scripts/database.ts';
import { browserDatabase } from './helpers.ts';

/* What the tests for checkout and for cash orders share. */

/** Acts out what a test cannot wait for. */
export async function change(query: string, ...values: unknown[]) {
  const { client } = await connect(browserDatabase());
  await client.query(query, values);
  await client.end();
}

/**
 * All tests come from one address, which may place only so many orders in an hour, and they buy the
 * same mugs.
 */
export async function makeRoom() {
  await change(`delete from rate_limits where key like 'order%:ip:%'`);
  await change(`update stock set on_hand = reserved + 20
    where variant_id = (select id from variants where sku = 'MUG-STN-2')`);
}

/** The parcel's way to the door has its own test. */
export async function arrive(number: string) {
  await change(`update orders set status = 'delivered' where number = $1`, number);
  await change(
    `insert into shipments (order_id, courier, delivered_at)
     select id, 'India Post', now() from orders where number = $1`,
    number,
  );
}

/** The link in the newest email about an order. */
export async function linkFor(page: Page, number: string) {
  const inbox = await page.context().newPage();
  await inbox.goto('/dev/emails');
  const text = await inbox.locator('li', { hasText: number }).first().innerText();
  await inbox.close();
  return /http\S+\?key=\w+/.exec(text)![0];
}

export const payButton = (page: Page) => page.getByRole('button', { name: /^Pay ₹/ });
export const news = (page: Page) => page.getByRole('status').getByRole('heading');
export const window_ = (page: Page) => page.getByRole('dialog', { name: /to ZUNO$/ });
export const pressIn = (page: Page, name: string) =>
  window_(page).getByRole('button', { name, exact: true }).click();

export async function goToCheckout(page: Page, path = '/p/stoneware-mugs-pair') {
  await page.goto(path);
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await page.getByRole('link', { name: 'View cart' }).click();
  await page.getByRole('link', { name: 'Go to checkout' }).click();
  await expect(page.getByRole('heading', { name: 'Your order' })).toBeVisible();
}
export async function fillAddress(page: Page) {
  await page.getByLabel('Full name').fill('Asha Rao');
  await page.getByLabel('Mobile number').fill('98765 43210');
  await page.getByLabel('Pincode').fill('560038');
  await page.getByLabel('House, building and street').fill('12, 4th Cross, Indiranagar');
  await page.getByLabel('City or town').fill('Bengaluru');
}
export const emailFor = (name: string, project: string) => `${name}-${project}-${Date.now()}@example.com`;
export const numberOf = (page: Page) => /ZN\d{8}/.exec(page.url())![0];

/** Buys a pair of mugs as a guest and answers with the number of the order. */
export async function buy(page: Page, email: string) {
  await goToCheckout(page);
  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  await payButton(page).click();
  await pressIn(page, 'Pay');
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
  return numberOf(page);
}

/* Cash */

export const cash = (page: Page) => page.getByRole('radio', { name: /^Cash on delivery/ });
export const placeButton = (page: Page) => page.getByRole('button', { name: 'Place order, ₹1,678 in cash' });

/** Orders two mugs in cash and waits on the page of the order. */
export async function orderInCash(page: Page, email: string) {
  await goToCheckout(page);
  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  await cash(page).check();
  await placeButton(page).click();
  await expect(news(page)).toHaveText('Check your email to confirm this order');
}

/* What staff do */

/** From an order that is ready to pack to a parcel with the courier, on its page in admin. */
export async function packAndSend(desk: Page) {
  const status = desk.locator('.news').getByRole('heading');
  await expect(status).toHaveText('Ready to pack');
  for (const box of ['open', 'closed']) {
    const chosen = desk.waitForEvent('filechooser');
    await desk.getByRole('button', { name: `Photograph the ${box} box` }).click();
    await (await chosen).setFiles('public/samples/mugs.webp');
    await expect(desk.getByRole('img', { name: `The ${box} box` })).toBeVisible();
  }
  await desk.getByRole('button', { name: 'Mark as packed' }).click();
  await desk.getByLabel('Courier').fill('India Post');
  await desk.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(status).toHaveText('On its way');
}
