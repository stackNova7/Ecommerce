import { expect, test, type Page } from '@playwright/test';
import { checkLayout, makeSignInOlder, openAsOwner, signIn } from './helpers.ts';
import { buy, change, emailFor, makeRoom, news } from './ordering.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  await makeRoom();
});
test.afterEach(() => expect(problems).toEqual([]));

/** The parcel's way to the door has its own test. */
async function arrive(number: string) {
  await change(`update orders set status = 'delivered' where number = $1`, number);
  await change(
    `insert into shipments (order_id, courier, delivered_at)
     select id, 'India Post', now() from orders where number = $1`,
    number,
  );
}
const part = (page: Page, name: string) => page.getByRole('region', { name });

test('a paid order is cancelled, and its page says when the money comes back', async ({ page }, info) => {
  const number = await buy(page, emailFor('cancel', info.project.name));
  const opener = page.getByRole('button', { name: 'Cancel the order' });
  await opener.click();
  const sure = part(page, 'Cancel this order?');
  await expect(sure.getByRole('heading')).toBeFocused();
  await expect(sure).toContainText(/₹[\d,]+ goes back the way you paid/);
  await checkLayout(page);
  await sure.getByRole('button', { name: 'Keep my order' }).click();
  await expect(opener).toBeFocused();
  await opener.click();
  await sure.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(news(page)).toHaveText('This order was cancelled');
  await expect(news(page)).toBeFocused();
  await expect(page.getByText('Your money is on its way back.')).toBeVisible();
  await expect(page.getByLabel('Your refund')).toContainText('We send it by');
  await expect(opener).toHaveCount(0);
  await checkLayout(page);

  await page.goto(`/orders/${number}/return`);
  await expect(page.getByText('There is nothing in this order that can be sent back now.')).toBeVisible();
  await checkLayout(page);
});

test('something broken is sent back, checked and paid back', async ({ page, browser, baseURL }, info) => {
  test.slow();
  const number = await buy(page, emailFor('return', info.project.name));
  await expect(page.getByRole('link', { name: 'Send something back' })).toHaveCount(0);
  await arrive(number);
  await page.reload();
  await expect(news(page)).toHaveText('Your order has arrived');
  await page.getByRole('link', { name: 'Send something back' }).click();

  // The only thing in the order is chosen already.
  const mugs = page.getByRole('checkbox', { name: /^Stoneware mugs/ });
  await expect(mugs).toBeChecked();
  await mugs.uncheck();
  const ask = page.getByRole('button', { name: 'Ask for the return' });
  await ask.click();
  await expect(page.getByText('Choose what you want to send back.')).toBeVisible();
  await expect(mugs).toBeFocused();
  await mugs.check();
  await page.getByLabel('Why').selectOption('It arrived damaged or does not work');
  await ask.click();
  const note = page.getByLabel('What should we know?');
  await expect(note).toBeFocused();
  await note.fill('One handle has come off.');
  const chosen = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add a photo' }).click();
  await (await chosen).setFiles('public/samples/mugs.webp');
  await expect(page.getByRole('img', { name: 'Photo 1 of your return' })).toBeVisible();
  await checkLayout(page);
  await ask.click();

  const mine = part(page, 'Your return');
  await expect(mine).toContainText('We are looking at your request');
  await expect(page.getByRole('link', { name: 'Send something back' })).toHaveCount(0);
  await checkLayout(page);

  const staff = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  desk.on('pageerror', (error) => problems.push(error.message));
  const owner = await openAsOwner(desk, `returns-${info.project.name}`, '/admin/returns');
  await expect(desk.getByRole('link', { name: /^To answer/ })).toHaveAttribute('aria-current', 'page');
  await checkLayout(desk);
  await desk.getByRole('link', { name: number }).click();
  const status = desk.locator('.news').getByRole('heading');
  await expect(status).toHaveText('Waiting for your answer');
  await expect(desk.getByText('One handle has come off.')).toBeVisible();
  const photo = desk.getByRole('img', { name: /^The customer's photo/ });
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await checkLayout(desk);
  await desk.getByRole('button', { name: 'Do not accept it' }).click();
  await expect(desk.getByLabel('Message to the customer')).toBeFocused();
  await desk.getByLabel('Message to the customer').fill('Sorry about that.');
  await desk.getByRole('button', { name: 'Accept the return' }).click();
  await expect(status).toHaveText('Accepted, not here yet');
  await expect(status).toBeFocused();
  await desk.getByText('Send someone to collect it').click();
  await desk.getByLabel('Courier').fill('India Post');
  await checkLayout(desk);
  await desk.getByRole('button', { name: 'Mark as collected' }).click();
  await expect(status).toHaveText('On its way back');
  await page.reload();
  await expect(mine).toContainText('Collected by India Post');
  await expect(mine).toContainText('Sorry about that.');

  await desk.getByRole('button', { name: 'It has arrived' }).click();
  await expect(status).toHaveText('Here, to be checked');
  await desk.getByRole('button', { name: 'Finish the check' }).click();
  const condition = desk.getByLabel(/^How is it: Stoneware mugs/);
  await expect(condition).toBeFocused();
  await condition.selectOption('Damaged, pay it back and write it off');
  await checkLayout(desk);
  await desk.getByRole('button', { name: 'Finish the check' }).click();
  await expect(status).toHaveText('Checked, the refund is next');
  await expect(desk.getByText(/^Send ₹[\d,]+ by /)).toBeVisible();
  await checkLayout(desk);

  // Before money leaves, the owner signs in again and comes back to the same list.
  await makeSignInOlder(owner, 2);
  await desk.getByRole('link', { name: 'Go to refunds' }).click();
  const row = desk.getByRole('listitem').filter({ hasText: number });
  await expect(row).toContainText('Return');
  await checkLayout(desk);
  await row.getByRole('button', { name: /^Send ₹[\d,]+ now$/ }).click();
  await expect(desk.getByText('Before money leaves the store, please sign in again.')).toBeVisible();
  await signIn(desk, owner);
  await expect(desk).toHaveURL(/\/admin\/refunds$/);
  await row.getByRole('button', { name: /^Send ₹[\d,]+ now$/ }).click();
  await expect(part(desk, 'Sent').getByRole('link', { name: number })).toBeVisible();
  await checkLayout(desk);

  await page.reload();
  await expect(mine).toContainText('Your money is on its way');
  await expect(mine.getByLabel('Your refund')).toContainText('With your bank by about');
  await checkLayout(page);
  await mine.getByRole('link', { name: 'See the credit note' }).click();
  await expect(page).toHaveTitle(/^Credit note ZC\//);
  await expect(page.getByRole('article')).toContainText(number);
  await checkLayout(page);
  await page.getByRole('link', { name: 'Back to the order' }).click();
  await expect(mine).toBeVisible();
  await staff.close();
});

test('the owner cancels an order and the customer reads why it ended', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.slow(); // Buys something and signs in.
  const number = await buy(page, emailFor('stopped', info.project.name));
  const staff = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  await openAsOwner(desk, `stopping-${info.project.name}`, `/admin/orders/${number}`);
  await desk.getByText('Cancel this order').click();
  await expect(desk.getByText('Everything that was paid goes back to the customer')).toBeVisible();
  await checkLayout(desk);
  await desk.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(desk.locator('.news').getByRole('heading')).toHaveText('Cancelled');
  await page.reload();
  await expect(news(page)).toHaveText('This order was cancelled');
  await expect(page.getByText('We are sorry, we had to cancel it.')).toBeVisible();
  await staff.close();
});
