import { expect, test, type Page } from '@playwright/test';
import { checkLayout, openAsOwner } from './helpers.ts';
import {
  emailFor,
  fillAddress,
  goToCheckout,
  linkFor,
  makeRoom,
  news,
  numberOf,
  payButton,
  pressIn,
} from './ordering.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  await makeRoom();
});
test.afterEach(() => expect(problems).toEqual([]));

async function buy(page: Page, email: string) {
  await goToCheckout(page);
  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  await payButton(page).click();
  await pressIn(page, 'Pay');
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
  return numberOf(page);
}

test('an order is packed, photographed, labelled and sent, and its customer follows it', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.slow();
  const number = await buy(page, emailFor('parcel', info.project.name));
  const staff = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  desk.on('pageerror', (error) => problems.push(error.message));
  await openAsOwner(desk, `packing-${info.project.name}`, '/admin/orders');
  await expect(desk.getByRole('navigation', { name: 'Lists of orders' })).toContainText('To pack');
  await expect(desk.getByRole('link', { name: number })).toBeVisible();
  await checkLayout(desk);
  await desk.getByLabel('Order number, name, email or phone').fill(number);
  await desk.getByRole('button', { name: 'Search' }).click();
  await expect(desk.getByRole('link', { name: /^ZN\d{8}$/ })).toHaveCount(1);
  await desk.getByRole('link', { name: number }).click();

  const status = desk.locator('.news').getByRole('heading');
  await expect(status).toHaveText('Ready to pack');
  await expect(desk.getByText('Paid online. The courier collects nothing.')).toBeVisible();
  await desk.getByRole('button', { name: 'Mark as packed' }).click();
  await expect(desk.getByRole('alert')).toContainText('Add a photo of the open box');
  for (const box of ['open', 'closed']) {
    const chosen = desk.waitForEvent('filechooser');
    await desk.getByRole('button', { name: `Photograph the ${box} box` }).click();
    await (await chosen).setFiles('public/samples/lamp.webp');
    await expect(desk.getByRole('img', { name: `The ${box} box` })).toBeVisible();
  }
  await checkLayout(desk);

  await desk.getByRole('link', { name: 'Address label' }).click();
  const label = desk.getByRole('article');
  await expect(label).toContainText('Asha Rao');
  await expect(label).toContainText('Paid. Collect nothing.');
  await expect(label).toContainText(number);
  await checkLayout(desk);
  await desk.getByRole('link', { name: 'Back to the order' }).click();
  await desk.getByRole('link', { name: 'See the invoice' }).click();
  await expect(desk).toHaveTitle(/^Invoice ZN\//);
  await desk.getByRole('link', { name: 'Back to the order' }).click();

  await desk.getByRole('button', { name: 'Mark as packed' }).click();
  await expect(status).toHaveText('Packed, waiting for the courier');
  await expect(status).toBeFocused();
  await desk.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(desk.getByLabel('Courier')).toBeFocused();
  await desk.getByLabel('Courier').fill('India Post');
  await desk.getByLabel('Tracking number').fill('EX 1');
  await desk.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(desk.getByLabel('Tracking number')).toHaveAttribute('aria-invalid', 'true');
  await desk.getByLabel('Tracking number').fill('EX123456789IN');
  await desk.getByLabel('Tracking link').fill('https://example.com/follow');
  await desk.getByRole('button', { name: 'Mark as sent' }).click();
  await expect(status).toHaveText('On its way');
  await checkLayout(desk);

  // The customer opens the link from the newest email, on a device that knows nothing.
  const context = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const customer = await context.newPage();
  await customer.goto(await linkFor(page, number));
  await expect(news(customer)).toHaveText('Your order is on its way');
  await expect(customer.getByText('Tracking number EX123456789IN')).toBeVisible();
  await expect(customer.getByRole('link', { name: 'Follow the parcel' })).toHaveAttribute(
    'href',
    'https://example.com/follow',
  );
  const photo = customer.getByRole('img', { name: 'The closed box' });
  await photo.scrollIntoViewIfNeeded();
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(customer.locator('[aria-current="step"]')).toContainText('On its way');
  await checkLayout(customer);

  await desk.getByText('Correct the courier or tracking number').click();
  await desk.getByLabel('Tracking number').fill('EX987654321IN');
  await desk.getByRole('button', { name: 'Save parcel' }).click();
  await expect(desk.getByText('Saved.')).toBeVisible();
  await desk.getByRole('button', { name: 'Mark as delivered' }).click();
  await expect(status).toHaveText('Delivered');
  await customer.reload();
  await expect(news(customer)).toHaveText('Your order has arrived');
  await expect(customer.getByText('Tracking number EX987654321IN')).toBeVisible();
  await context.close();
  await staff.close();
});

test('the lists say when there is nothing in them or they cannot be read', async ({ page }, info) => {
  await openAsOwner(page, `lists-${info.project.name}`, '/admin/orders?q=nobody-has-this&group=all');
  await expect(page.getByText('No order fits.')).toBeVisible();
  await checkLayout(page);
  await page.route('**/api/admin/orders?*', (route) => route.abort());
  await page.getByRole('link', { name: /^To pack/ }).click();
  await expect(page.getByRole('alert')).toContainText('You seem to be offline.');
  await page.unroute('**/api/admin/orders?*');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('link', { name: /^To pack/ })).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page.getByLabel('Order number, name, email or phone')).toHaveValue('nobody-has-this');
});
