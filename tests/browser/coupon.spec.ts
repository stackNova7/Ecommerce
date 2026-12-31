import { expect, test } from '@playwright/test';
import { checkLayout, openAsOwner } from './helpers.ts';

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

test('the owner makes a coupon and a shopper uses it', async ({ page, browser, baseURL }, info) => {
  test.slow();
  const code = `SAVE${Date.now().toString(36).toUpperCase()}${info.project.name === 'phone' ? 'P' : 'L'}`;
  await openAsOwner(page, `coupon-${info.project.name}`, '/admin/coupons');
  await page.getByRole('button', { name: 'Add a coupon' }).click();
  const form = page.getByRole('region', { name: 'Add a coupon' });
  await form.getByLabel('Coupon code').fill('no');
  await form.getByRole('button', { name: 'Save coupon' }).click();
  await expect(form.getByText('Use 4 to 20 letters and digits')).toBeVisible();
  await expect(form.getByText('Enter a whole number from 1 to 100.')).toBeVisible();
  await expect(form.getByLabel('Coupon code')).toBeFocused();
  await checkLayout(page);
  await form.getByLabel('Coupon code').fill(code.toLowerCase());
  await form.getByLabel('Percent off').fill('10');
  await form.getByLabel('Smallest order (₹)').fill('1,500');
  await form.getByRole('button', { name: 'Save coupon' }).click();
  const coupon = page.locator('details', { hasText: code });
  await expect(coupon.locator('summary')).toContainText('10% off, works now, used 0 times');

  const context = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const shopper = await context.newPage();
  await shopper.goto('/p/notebooks-set-of-3');
  await shopper.getByRole('button', { name: 'Add to cart' }).click();
  await shopper.getByRole('link', { name: 'View cart' }).click();
  await shopper.getByText('Add a coupon').click();
  await shopper.getByLabel('Coupon code').fill('WRONGCODE');
  await shopper.getByRole('button', { name: 'Use coupon' }).click();
  await expect(shopper.getByText("We don't know this code. Check the spelling.")).toBeVisible();
  await expect(shopper.getByLabel('Coupon code')).toBeFocused();
  await checkLayout(shopper);
  await shopper.getByLabel('Coupon code').fill(code);
  await shopper.keyboard.press('Enter');
  await expect(shopper.getByText(`Add ₹601 more to your cart to use ${code}.`)).toBeVisible();
  await expect(shopper.getByRole('button', { name: 'Remove coupon' })).toBeFocused();
  await shopper.getByLabel(/^Quantity of/).selectOption('2');
  await expect(shopper.getByRole('row', { name: `Coupon ${code}` })).toContainText('−₹179.80');
  const total = shopper.getByRole('row', { name: /You pay/ });
  await expect(total).toContainText('₹1,667.20');
  await checkLayout(shopper);

  // Switching the coupon off counts at once.
  await coupon.locator('summary').click();
  await coupon.getByLabel('Shoppers can use this coupon').uncheck();
  await coupon.getByRole('button', { name: 'Save coupon' }).click();
  await expect(coupon.locator('summary')).toContainText('switched off');
  await shopper.reload();
  await expect(total).toContainText('₹1,847');
  await shopper.getByRole('button', { name: 'Remove coupon' }).click();
  await expect(shopper.locator('summary', { hasText: 'Add a coupon' })).toBeFocused();
  await context.close();
});
