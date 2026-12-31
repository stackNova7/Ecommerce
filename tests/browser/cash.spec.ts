import { expect, test, type Page } from '@playwright/test';
import { checkLayout, openAsOwner } from './helpers.ts';
import {
  change,
  emailFor,
  fillAddress,
  goToCheckout,
  news,
  numberOf,
  payButton,
  pressIn,
  window_,
} from './ordering.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  // All tests come from one address, and it may place only so many orders in an hour.
  await change(`delete from rate_limits where key like 'order%:ip:%'`);
});
test.afterEach(() => expect(problems).toEqual([]));

const cash = (page: Page) => page.getByRole('radio', { name: /^Cash on delivery/ });
const placeButton = (page: Page) => page.getByRole('button', { name: 'Place order, ₹1,678 in cash' });

/** Orders two mugs in cash and waits on the page of the order. */
async function orderInCash(page: Page, email: string) {
  await goToCheckout(page);
  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  await cash(page).check();
  await placeButton(page).click();
  await expect(news(page)).toHaveText('Check your email to confirm this order');
}
/** The link in the last email about an order. */
async function linkFor(page: Page, number: string) {
  const inbox = await page.context().newPage();
  await inbox.goto('/dev/emails');
  const text = await inbox.locator('li', { hasText: number }).first().innerText();
  await inbox.close();
  return /http\S+\?key=\w+/.exec(text)![0];
}

test('a guest orders in cash and confirms with the link, on another device', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.slow();
  const email = emailFor('cash', info.project.name);
  await page.goto('/p/stoneware-mugs-pair');
  await expect(page.getByText('Cash on delivery costs ₹30 extra.')).toBeVisible();
  await goToCheckout(page);
  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  await expect(page.getByRole('radio', { name: /^Pay now/ })).toBeChecked();
  await expect(page.getByRole('row', { name: 'You pay' })).toContainText('₹1,648');
  await cash(page).check();
  await expect(page.getByRole('row', { name: 'Cash on delivery' })).toContainText('₹30');
  await expect(page.getByRole('row', { name: 'You pay' })).toContainText('₹1,678');
  await expect(page.getByText('Confirm there within 48 hours')).toBeVisible();
  await checkLayout(page);
  await placeButton(page).click();

  await expect(news(page)).toHaveText('Check your email to confirm this order');
  await expect(page.getByText(`Open the link we sent to ${email}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm order' })).toHaveCount(0);
  await expect(page.getByRole('row', { name: 'Total' })).toContainText('₹1,678');
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Cart/ }),
  ).toHaveText('Cart');
  await checkLayout(page);
  await page.getByRole('button', { name: 'Send the email again' }).click();
  await expect(page.getByText('We have sent it again.')).toBeVisible();

  const number = numberOf(page);
  const link = await linkFor(page, number);
  const context = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const other = await context.newPage();
  await other.goto(link);
  await expect(news(other)).toHaveText('One more step: confirm your order');
  // The key is not in the address, so it is not passed on with the page.
  expect(other.url()).toBe(`${baseURL}/orders/${number}`);
  await expect(other.getByText('You pay ₹1,678 in cash when it arrives.')).toBeVisible();
  await checkLayout(other);
  await other.getByRole('button', { name: 'Confirm order' }).click();
  await expect(news(other)).toHaveText('Thank you, your order is confirmed');
  await expect(news(other)).toBeFocused();
  await expect(other.getByText('Please have ₹1,678 ready in cash.')).toBeVisible();
  await expect(other.getByRole('button', { name: 'Pay ₹1,648 online instead' })).toBeVisible();
  await checkLayout(other);
  await context.close();
  // The page that is still open on the first device looks again when someone comes back to it.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
});

test('a cash order is paid online instead, at the second try', async ({ page }, info) => {
  test.slow();
  await orderInCash(page, emailFor('switch', info.project.name));
  await page.goto(await linkFor(page, numberOf(page)));
  await expect(page.getByText('Paying online saves you ₹30.')).toBeVisible();
  const online = page.getByRole('button', { name: 'Pay ₹1,648 online instead' });
  await online.click();
  await expect(window_(page)).toContainText('Pay ₹1,648 to ZUNO');
  await pressIn(page, 'Close');
  await expect(news(page)).toHaveText('One more step: confirm your order');
  await online.click();
  await pressIn(page, 'Pay');
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
  await expect(page.getByText('It arrives in 2 to 3 days.')).toBeVisible();
  await expect(page.getByText('in cash')).toHaveCount(0);
  await expect(page.getByRole('row', { name: 'Total' })).toContainText('₹1,648');
  await expect(page.getByRole('row', { name: 'Cash on delivery' })).toHaveCount(0);
  await checkLayout(page);
});

test('a cash order nobody confirms is cancelled, and the page says so', async ({ page }, info) => {
  await orderInCash(page, emailFor('late', info.project.name));
  await change(
    `update orders set confirm_by = now() - interval '1 minute', check_at = now() where number = $1`,
    numberOf(page),
  );
  await page.reload();
  await expect(news(page)).toHaveText('This order was cancelled');
  await expect(page.getByRole('link', { name: 'Go to the shop' })).toBeVisible();
  await expect(page.getByRole('button', { name: /online instead/ })).toHaveCount(0);
  await checkLayout(page);
});

test('cash is not offered where it is not possible, and the reason is there', async ({ page }, info) => {
  // Other tests use other pincodes, so this area is only for this test.
  const prefix = info.project.name === 'phone' ? '5921' : '5922';
  await change('delete from delivery_zones where name = $1', prefix);
  await change(
    `with area as (insert into delivery_zones (name, charge_paise, days_min, days_max, cash_allowed)
       values ($1, 4900, 2, 3, false) returning id)
     insert into delivery_prefixes (prefix, zone_id) select $1, id from area`,
    prefix,
  );
  await goToCheckout(page);
  await fillAddress(page);
  await cash(page).check();
  await expect(placeButton(page)).toBeVisible();
  await page.getByLabel('Pincode').fill(`${prefix}01`);
  await expect(page.getByText('There is no cash on delivery to this pincode.')).toBeVisible();
  await expect(cash(page)).toBeDisabled();
  await expect(page.getByRole('radio', { name: /^Pay now/ })).toBeChecked();
  await expect(payButton(page)).toHaveText('Pay ₹1,648');
  await checkLayout(page);

  // Orders from other tests keep mugs, and this needs ten that are free.
  await change(`update stock set on_hand = reserved + 20
    where variant_id = (select id from variants where sku = 'MUG-STN-2')`);
  await page.request.put('/api/cart/items/MUG-STN-2', {
    data: { quantity: 10 },
    headers: { origin: new URL(page.url()).origin },
  });
  await page.getByLabel('Pincode', { exact: true }).fill('560038');
  await expect(page.getByText('Cash on delivery is for orders up to ₹10,000.')).toBeVisible();
  await expect(cash(page)).toBeDisabled();
});

test('the owner sees and saves the rules for cash', async ({ page }, info) => {
  await openAsOwner(page, `cash-${info.project.name}`, '/admin/delivery');
  const hours = page.getByLabel('Hours to confirm');
  await expect(hours).toHaveValue('48');
  await expect(page.getByLabel('Accept cash on delivery')).toBeChecked();
  await hours.fill('1');
  await page.getByRole('button', { name: 'Save cash on delivery' }).click();
  await expect(hours).toBeFocused();
  await expect(page.getByText('Enter a whole number of hours from 2 to 168.')).toBeVisible();
  await checkLayout(page);
  // Other tests order in cash at the same time, so the rules stay what they were.
  await hours.fill('48');
  await page.getByRole('button', { name: 'Save cash on delivery' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.getByLabel('Pincode', { exact: true }).fill('560001');
  await expect(page.getByText('Cash on delivery is possible.')).toBeVisible();
});
