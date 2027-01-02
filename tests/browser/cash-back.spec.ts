import { expect, test, type Browser, type Page } from '@playwright/test';
import { checkLayout, openAsOwner } from './helpers.ts';
import { emailFor, linkFor, makeRoom, news, numberOf, orderInCash, packAndSend } from './ordering.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  await makeRoom();
});
test.afterEach(() => expect(problems).toEqual([]));

/** A cash order that is confirmed with the link, and the owner's page about it. */
async function start(page: Page, browser: Browser, baseURL: string, name: string) {
  await orderInCash(page, emailFor(name, 'cash'));
  const number = numberOf(page);
  await page.goto(await linkFor(page, number));
  await page.getByRole('button', { name: 'Confirm order' }).click();
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
  const staff = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  desk.on('pageerror', (error) => problems.push(error.message));
  await openAsOwner(desk, name, `/admin/orders/${number}`);
  return { number, desk, status: desk.locator('.news').getByRole('heading') };
}

test('a cash order goes the whole way: bought, packed, delivered, sent back and paid back by UPI', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  const { number, desk, status } = await start(page, browser, baseURL!, `upi-${info.project.name}`);
  await packAndSend(desk);
  await desk.getByRole('button', { name: 'Mark as delivered' }).click();
  await expect(status).toHaveText('Delivered');

  await page.reload();
  await page.getByRole('link', { name: 'Send something back' }).click();
  await page.getByLabel('Why').selectOption('It arrived damaged or does not work');
  await page.getByLabel('What should we know?').fill('One is cracked.');
  await page.getByRole('button', { name: 'Ask for the return' }).click();
  const mine = page.getByRole('region', { name: 'Your return' });
  await expect(mine).toContainText('We are looking at your request');

  await desk.goto('/admin/returns');
  await desk.getByRole('link', { name: number }).click();
  await desk.getByRole('button', { name: 'Accept the return' }).click();
  await desk.getByRole('button', { name: 'It has arrived' }).click();
  await desk.getByLabel(/^How is it: Stoneware mugs/).selectOption('Damaged, pay it back and write it off');
  await desk.getByRole('button', { name: 'Finish the check' }).click();
  await expect(status).toHaveText('Checked, the refund is next');
  const row = desk.getByRole('listitem').filter({ hasText: number });
  await desk.goto('/admin/refunds');
  await expect(row).toContainText('The customer has not typed a UPI ID yet.');

  // The link in the newest email leads to the page where the customer answers.
  await page.goto(await linkFor(page, number));
  await expect(mine).toContainText('Where should we send ₹1,678?');
  const upi = page.getByLabel('UPI ID');
  await upi.fill('asha@example.com');
  await page.getByRole('button', { name: 'Save UPI ID' }).click();
  await expect(upi).toBeFocused();
  await expect(upi).toHaveAttribute('aria-invalid', 'true');
  await checkLayout(page);
  await upi.fill('asha@ybl');
  await page.getByRole('button', { name: 'Save UPI ID' }).click();
  await expect(page.getByText('We send it to asha@ybl.')).toBeVisible();
  await expect(mine).toContainText('We send it by');
  await checkLayout(page);

  await desk.reload();
  await row.getByRole('button', { name: 'Pay ₹1,678 by UPI' }).click();
  await expect(row.getByText('asha@ybl')).toBeVisible();
  await expect(row.getByRole('link', { name: 'Open in a UPI app' })).toHaveAttribute(
    'href',
    /^upi:\/\/pay\?pa=asha%40ybl&.+am=1678\.00/,
  );
  await row.getByRole('button', { name: 'I have paid it' }).click();
  await expect(row.getByLabel('UPI reference')).toBeFocused();
  await checkLayout(desk);
  await row.getByRole('button', { name: 'This UPI ID does not work' }).click();
  await expect(row).toContainText('The customer has to type it again.');

  await page.reload();
  await expect(mine).toContainText('The UPI ID did not work.');
  await upi.fill('asha@okicici');
  await page.getByRole('button', { name: 'Save UPI ID' }).click();
  await expect(page.getByText('We send it to asha@okicici.')).toBeVisible();
  await desk.reload();
  await row.getByRole('button', { name: 'Pay ₹1,678 by UPI' }).click();
  // Numbers are used once, so each run needs its own.
  const reference = String(Date.now()).slice(-12);
  await row.getByLabel('UPI reference').fill(reference);
  await row.getByRole('button', { name: 'I have paid it' }).click();
  await expect(desk.getByRole('region', { name: 'Sent' })).toContainText(`Bank reference ${reference}`);
  await checkLayout(desk);
  await page.reload();
  await expect(mine.getByLabel('Your refund')).toContainText(reference);
  await expect(upi).toHaveCount(0);
  await checkLayout(page);
  await desk.context().close();
});

test('a parcel that nobody took is checked and goes back on sale', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.slow();
  const { desk, status } = await start(page, browser, baseURL!, `back-${info.project.name}`);
  await packAndSend(desk);
  await desk.getByText('It came back undelivered').click();
  await desk.getByRole('button', { name: 'Mark as come back' }).click();
  const condition = desk.getByLabel(/^How is it: Stoneware mugs/);
  await expect(condition).toBeFocused();
  await condition.selectOption('Good, sell it again');
  await checkLayout(desk);
  await desk.getByRole('button', { name: 'Mark as come back' }).click();
  await expect(status).toHaveText('Came back undelivered');
  await page.reload();
  await expect(news(page)).toHaveText('The parcel came back to us');
  await expect(page.getByText('You have paid nothing.')).toBeVisible();
  await checkLayout(page);
  await desk.context().close();
});
