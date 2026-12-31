import { expect, test, type Page } from '@playwright/test';
import { checkLayout, signIn } from './helpers.ts';

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

const add = async (page: Page, path: string) => {
  await page.goto(path);
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await expect(page.getByRole('link', { name: 'View cart' })).toBeVisible();
};
const header = (page: Page) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Cart/ });
const total = (page: Page) => page.getByRole('row', { name: /You pay/ });

test('a guest fills a cart, changes it and finds it again', async ({ page }) => {
  await page.goto('/cart');
  await expect(page.getByText('Your cart is empty.')).toBeVisible();
  await expect(header(page)).toHaveText('Cart');
  await checkLayout(page);

  await add(page, '/p/steel-bottle-1-litre');
  await expect(page.getByText('Added to your cart.')).toBeVisible();
  await expect(header(page)).toHaveAccessibleName('Cart, 1 in it');
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await expect(page.getByText('Your cart has 2 of these.')).toBeVisible();
  // A sold-out colour offers an email, not the cart.
  await page.getByRole('radio', { name: 'Moss' }).check();
  await expect(page.getByRole('button', { name: 'Add to cart' })).toBeHidden();
  await expect(page.getByText('Your cart has 2 of these.')).toBeHidden();
  await checkLayout(page);

  await add(page, '/p/notebooks-set-of-3');
  await page.getByRole('link', { name: 'View cart' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your cart');
  await expect(page.getByRole('row', { name: /You pay, from/ })).toContainText('₹3,546');
  await checkLayout(page);

  await page.getByLabel('Delivery pincode').fill('57');
  await page.getByRole('button', { name: 'Update prices' }).click();
  await expect(page.getByText('Enter a 6-digit pincode')).toBeVisible();
  await page.getByLabel('Delivery pincode').fill('570001');
  await page.keyboard.press('Enter');
  await expect(total(page)).toContainText('₹3,566');
  await expect(page.getByText('Arrives in 3 to 5 days')).toBeVisible();

  await page.getByLabel(/^Quantity of Steel bottle/).selectOption('3');
  await expect(total(page)).toContainText('₹4,865');
  await expect(header(page)).toHaveAccessibleName('Cart, 4 in it');

  await page.getByRole('button', { name: /^Remove Steel bottle/ }).click();
  await expect(page.getByText('Steel bottle, 1 litre, Blue is no longer in your cart.')).toBeVisible();
  await expect(total(page)).toContainText('₹968');
  await page.getByRole('button', { name: 'Put it back' }).click();
  await expect(total(page)).toContainText('₹4,865');

  // The cart is still there after the page is closed, and the pincode counts everywhere.
  const again = await page.context().newPage();
  await again.goto('/');
  await expect(header(again)).toHaveAccessibleName('Cart, 4 in it');
  await expect(again.getByText('Prices now include delivery to 570001.')).toBeVisible();
  await again.close();
});

test('the cart says when something sells out or was asked for twice', async ({ page }) => {
  await add(page, '/p/steel-bottle-1-litre?v=BTL-1L-SND');
  const button = page.getByRole('button', { name: 'Add to cart' });
  await button.click();
  await expect(page.getByText('Your cart has 2 of these.')).toBeVisible();
  await button.click();
  await expect(page.getByText('Your cart has 3 of these.')).toBeVisible();
  await button.click();
  await expect(page.getByText('Only 3 left. You can have up to 3 in your cart.')).toBeVisible();

  // The server answers with a cart in which one thing has since sold out.
  await page.route('**/api/cart', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const [line] = body.cart.lines;
    body.cart.unavailable = [{ ...line, quantity: 0, max: 0 }];
    Object.assign(body.cart, { lines: [], count: 0, itemsPaise: 0, totalPaise: 0 });
    await route.fulfill({ response, json: body });
  });
  await page.goto('/cart');
  await expect(page.getByRole('heading', { name: 'Not available now' })).toBeVisible();
  await expect(page.getByText('Sold out')).toBeVisible();
  await expect(total(page)).toContainText('₹0');
  await checkLayout(page);
});

test('a cart moves into the account at sign-in and stays there after signing out', async ({ page }, info) => {
  const email = `cart-${info.project.name}-${Date.now()}@example.com`;
  await add(page, '/p/notebooks-set-of-3');
  await page.goto('/login?next=/cart');
  await signIn(page, email);
  await expect(page.getByRole('button', { name: /^Remove/ })).toHaveCount(1);
  await expect(header(page)).toHaveAccessibleName('Cart, 1 in it');
  expect((await page.context().cookies()).map((cookie) => cookie.name)).not.toContain('zuno.cart');

  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/');
  await expect(header(page)).toHaveAccessibleName('Cart');
  await page.goto('/cart');
  await expect(page.getByText('Your cart is empty.')).toBeVisible();
});

test('a cart that cannot be read or changed says so', async ({ page }) => {
  await add(page, '/p/notebooks-set-of-3');
  await page.route('**/api/cart/items', (route) => route.abort(), { times: 1 });
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await expect(page.getByText('You seem to be offline.')).toBeVisible();

  await page.goto('/cart');
  await page.route('**/api/cart/items/*', (route) => route.abort(), { times: 1 });
  await page.getByLabel(/^Quantity of/).selectOption('4');
  await expect(page.getByRole('alert').filter({ hasText: 'You seem to be offline.' })).toBeVisible();
  await expect(page.getByLabel(/^Quantity of/)).toHaveValue('1');

  await page.route('**/api/cart', (route) => route.abort());
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'You seem to be offline.' })).toBeVisible();
});
