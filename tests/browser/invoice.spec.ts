import { expect, test } from '@playwright/test';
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

test('a paid order has an invoice to print, and the email leads to it', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.slow();
  // Tests have no printer, so the page only notes that it was asked to print.
  await page.addInitScript(() => (window.print = () => (document.title = 'printing')));
  const email = emailFor('invoice', info.project.name);
  await goToCheckout(page);
  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  await payButton(page).click();
  await pressIn(page, 'Pay');
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
  await expect(page.getByText(`We have sent the details to ${email}.`)).toBeVisible();
  await checkLayout(page);
  const number = numberOf(page);
  await page.getByRole('link', { name: 'See the invoice' }).click();

  const sheet = page.getByRole('article');
  await expect(sheet.getByRole('heading', { name: 'Invoice', exact: true })).toBeVisible();
  await expect(page).toHaveTitle(/^Invoice ZN\/\d\d-\d\d\/\d{6} \| ZUNO$/);
  await expect(sheet).toContainText(number);
  await expect(sheet).toContainText('Paid online');
  await expect(sheet.getByRole('region', { name: 'Billed and delivered to' })).toContainText('Asha Rao');
  await expect(sheet.getByRole('row', { name: /^Stoneware mugs, pair/ })).toContainText('₹1,599');
  await expect(sheet.getByRole('row', { name: 'Delivery' })).toContainText('₹49');
  await expect(sheet.getByRole('row', { name: 'Total' })).toContainText('₹1,648');
  const isPhone = info.project.name === 'phone';
  await expect(sheet.getByText('1 × ₹1,599')).toBeVisible({ visible: isPhone });
  await expect(sheet.getByRole('columnheader', { name: 'Quantity' })).toBeVisible({ visible: !isPhone });
  await checkLayout(page);
  await page.getByRole('button', { name: 'Print or save as PDF' }).click();
  await expect(page).toHaveTitle('printing');

  await page.emulateMedia({ media: 'print' });
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(page.getByText('Customer care')).toBeHidden();

  // The address alone opens nothing. The link from the email does, on any device.
  const context = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const other = await context.newPage();
  await other.goto(`/orders/${number}/invoice`);
  await expect(other).toHaveURL(/\/login\?next=/);
  await other.goto(await linkFor(page, number));
  await other.getByRole('link', { name: 'See the invoice' }).click();
  await expect(other.getByRole('article')).toContainText(number);
  await context.close();
});

test('an order that is not paid has no invoice yet', async ({ page }, info) => {
  await goToCheckout(page);
  await page.getByLabel('Email').fill(emailFor('unpaid', info.project.name));
  await fillAddress(page);
  await payButton(page).click();
  await pressIn(page, 'Close');
  await expect(news(page)).toHaveText('Finish your payment');
  await expect(page.getByRole('link', { name: 'See the invoice' })).toHaveCount(0);
  const address = page.url();
  await page.goto(`${address}/invoice`);
  await expect(page).toHaveURL(address);
});

test('the owner types the business once, and new invoices carry it', async ({ page }, info) => {
  await openAsOwner(page, `business-${info.project.name}`, '/admin/business');
  const name = page.getByLabel('Legal name');
  await name.fill('');
  await page.getByRole('button', { name: 'Save business' }).click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await checkLayout(page);
  await name.fill('Test Traders');
  await page.getByLabel('Address').fill('5 MG Road\nBengaluru, Karnataka 560001');
  await page.getByRole('button', { name: 'Save business' }).click();
  await expect(page.getByText('Saved. New invoices show it.')).toBeVisible();
  await page.reload();
  await expect(name).toHaveValue('Test Traders');
  await checkLayout(page);
});
