import { expect, test } from '@playwright/test';
import { checkLayout, makeSignInOlder, promote, readCode, signIn } from './helpers.ts';

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

test('prices include delivery once a pincode is known', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Everything you need.');
  const bottle = page.getByRole('link', { name: /Steel bottle/ });
  await expect(bottle).toContainText('₹1,299');
  await checkLayout(page);

  const pincode = page.getByLabel('Delivery pincode');
  await pincode.fill('5600');
  await pincode.press('Enter');
  await expect(page.getByText('Enter a 6-digit pincode')).toBeVisible();

  await pincode.fill('560001');
  await page.getByRole('button', { name: 'Update prices' }).click();
  await expect(bottle).toContainText('₹1,348');
  await expect(bottle).toContainText('₹1,299 + ₹49 delivery');

  await bottle.click();
  await expect(page).toHaveTitle('Steel bottle, 1 litre | ZUNO');
  const total = page.getByRole('row', { name: /You pay/ });
  await expect(total).toContainText('₹1,348');
  await expect(page.getByText('Arrives in 2 to 3 days')).toBeVisible();
  await expect(page.getByText('GST')).toHaveCount(0);
  await checkLayout(page);

  await page.getByRole('radio', { name: 'Moss' }).check();
  await expect(total).toContainText('₹1,448');
  await expect(page.getByText('Sold out')).toBeVisible();
  await expect(page.getByText('MRP')).toBeHidden();
  await expect(page.locator('[data-picture]:visible')).toHaveAttribute('alt', 'Moss green steel bottle');

  // The link to one colour can be shared, and the pincode is remembered.
  await page.reload();
  await expect(page.getByRole('radio', { name: 'Moss' })).toBeChecked();
  await expect(total).toContainText('₹1,448');

  await page.getByLabel('Delivery pincode').fill('110001');
  await page.getByRole('button', { name: 'Update prices' }).click();
  await expect(page.getByText("We don't deliver to 110001 yet.")).toBeVisible();
  await expect(page.getByRole('row', { name: /Delivery to 110001/ })).toContainText('Not available');
});

test('the product page works without scripts', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, baseURL: baseURL! });
  const page = await context.newPage();
  await page.goto('/p/steel-bottle-1-litre?v=BTL-1L-SND');
  await expect(page.getByText('Only 3 left')).toBeVisible();
  await expect(page.getByRole('row', { name: /You pay, from/ })).toContainText('₹1,348');
  await context.close();
});

test('a pincode check that fails says so and can be tried again', async ({ page }) => {
  await page.route('**/api/delivery/zones', (route) => route.abort(), { times: 1 });
  await page.goto('/');
  await page.getByLabel('Delivery pincode').fill('560001');
  await page.getByRole('button', { name: 'Update prices' }).click();
  await expect(page.getByText('We could not check that pincode')).toBeVisible();
  await page.getByRole('button', { name: 'Update prices' }).click();
  await expect(page.getByText('Prices now include delivery to 560001.')).toBeVisible();
});

test('only staff can open admin', async ({ page }, info) => {
  test.slow(); // Signs in twice.
  const email = `owner-${info.project.name}-${Date.now()}@example.com`;

  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin$/);
  await checkLayout(page);
  await signIn(page, email);

  await expect(page.getByRole('heading', { name: 'This page is for staff' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  expect((await page.request.get('/admin')).status()).toBe(403);
  expect((await page.request.get('/api/admin/stock')).status()).toBe(403);
  await checkLayout(page);

  await promote(email);
  await page.reload();
  await expect(page.getByRole('row', { name: /BTL-1L-SND/ })).toContainText('Only 3 left');
  await page.getByLabel('Find a product').fill('bottle moss');
  await expect(page.getByRole('row')).toHaveCount(2);
  await expect(page.getByRole('row', { name: /BTL-1L-MSS|Moss/ })).toContainText('Sold out');
  await checkLayout(page);

  await makeSignInOlder(email, 13);
  await page.reload();
  await expect(page.getByText('Staff sign in again every 12 hours')).toBeVisible();
  await signIn(page, email);
  await expect(page.getByRole('table')).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL('/');
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login/);
});

test('sign-in explains mistakes and returns to the account', async ({ page }, info) => {
  const email = `asha-${info.project.name}-${Date.now()}@example.com`;
  await page.goto('/account');
  await page.getByLabel('Email', { exact: true }).fill('asha');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Enter an email address' })).toBeVisible();

  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.keyboard.press('Enter');
  const code = page.getByLabel('6-digit code');
  await expect(code).toBeFocused();
  const right = await readCode(page, email);
  await code.fill(right === '111111' ? '222222' : '111111');
  await page.keyboard.press('Enter');
  await expect(page.getByText('That code is not right')).toBeVisible();
  await checkLayout(page);

  await code.fill(right);
  await page.keyboard.press('Enter');
  await expect(page.getByText(`Signed in as ${email}`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open admin' })).toHaveCount(0);
  await checkLayout(page);
});

test('a link cannot send people to another site after sign-in', async ({ page }) => {
  await page.goto('/login?next=//bad.example');
  await expect(page.locator('[data-login]')).toHaveAttribute('data-next', '/account');
});

test('unknown pages say so', async ({ page }) => {
  for (const path of ['/p/none', '/nothing-here']) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText("We can't find that page");
  }
});

test('the shop can be searched, filtered and shared', async ({ page }, info) => {
  await page.goto('/');
  const search = page.getByRole('searchbox', { name: 'Search products' });
  if (info.project.name === 'phone') {
    // A narrow header has no room for the search link. The products page opens with the field.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Products' }).click();
    await expect(search).toBeInViewport();
  } else {
    await page.getByRole('link', { name: 'Search' }).click();
    await expect(search).toBeFocused();
  }
  await search.fill('botle');
  await search.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Results for “botle”');
  await expect(page.getByText('These are the closest products.')).toBeVisible();
  await expect(page.locator('[data-card]')).toHaveCount(1);
  await checkLayout(page);

  await page.getByRole('link', { name: 'Travel' }).click();
  await page.getByText('Filter and sort').click();
  await page.getByRole('checkbox', { name: 'Moss' }).check();
  await page.getByRole('checkbox', { name: 'Steel' }).check();
  await checkLayout(page);
  await page.getByRole('button', { name: 'Show products' }).click();
  await expect(page).toHaveURL('/shop/travel?sort=newest&colour=Moss&d.material=Steel');
  await expect(page.locator('[data-card]')).toContainText('₹1,399');

  await page.getByText('Add your pincode').click();
  await page.getByLabel('Delivery pincode').fill('560001');
  await page.getByRole('button', { name: 'Update prices' }).click();
  await expect(page.getByText('Delivery to 560001 included')).toBeVisible();
  await expect(page.locator('[data-card]')).toContainText('₹1,448');

  await page.locator('[data-card]').click();
  await expect(page.getByRole('radio', { name: 'Moss' })).toBeChecked();
  await page.goBack();
  await page.getByRole('link', { name: 'Remove filter: Moss' }).click();
  await expect(page.locator('[data-card]')).toContainText('₹1,348');

  await page.goto('/shop/travel?max=10');
  await expect(page.getByText('Nothing fits these filters.')).toBeVisible();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(page.locator('[data-card]')).toHaveCount(1);
  expect((await page.goto('/shop/nowhere'))?.status()).toBe(404);
});

test('a sold-out product can be asked for, and any product saved', async ({ page }, info) => {
  test.slow(); // Signs in.
  const email = `saver-${info.project.name}-${Date.now()}@example.com`;
  await page.goto('/p/steel-bottle-1-litre');
  const alert = page.getByLabel('Email me when it is back');
  await expect(alert).toBeHidden();
  await expect(page.getByRole('row', { name: 'Lowest price in 30 days' })).toContainText('₹1,199');
  await page.getByRole('radio', { name: 'Moss' }).check();
  await expect(page.getByRole('row', { name: 'Lowest price in 30 days' })).toBeHidden();
  await alert.fill('asha@');
  await alert.press('Enter');
  await expect(page.getByText('Enter an email address')).toBeVisible();
  await alert.fill(email);
  await page.getByRole('button', { name: 'Email me' }).click();
  await expect(page.getByText(`We will send one email to ${email}`)).toBeVisible();
  await checkLayout(page);

  await page.getByRole('button', { name: 'Save for later' }).click();
  await signIn(page, email);
  // Back on the same version, and saved without a second press.
  await expect(page).toHaveURL('/p/steel-bottle-1-litre?v=BTL-1L-MOS');
  const saved = page.getByRole('button', { name: 'Saved' });
  await expect(saved).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('link', { name: 'Account' }).click();
  await expect(page.locator('[data-card]')).toContainText('Steel bottle');
  await checkLayout(page);
  await page.locator('[data-card]').click();
  await saved.click();
  await expect(page.getByRole('button', { name: 'Save for later' })).toBeVisible();
  await page.goto('/account');
  await expect(page.getByText('Products you save appear here.')).toBeVisible();
});

test('a version chosen before the page has finished loading stays chosen', async ({ page }) => {
  let release = () => {};
  const chosen = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/*.js', async (route) => {
    await chosen;
    await route.continue();
  });
  await page.goto('/p/steel-bottle-1-litre', { waitUntil: 'commit' });
  await page.getByRole('radio', { name: 'Moss' }).check();
  release();
  await expect(page.getByLabel('Email me when it is back')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Moss' })).toBeChecked();
  await expect(page).toHaveURL('/p/steel-bottle-1-litre?v=BTL-1L-MOS');
});

test('the price history can be read with a mouse, a keyboard or a table', async ({ page }) => {
  await page.goto('/p/steel-bottle-1-litre');
  const past = page.locator('[data-history]:visible');
  await expect(past.getByText('Lowest in the last 30 days')).toContainText('₹1,199');
  const chart = past.getByRole('group', { name: /Price chart/ });
  await chart.locator('.plot').hover({ position: { x: 2, y: 20 } });
  await expect(chart.getByRole('status')).toContainText('₹1,499');
  await past.getByText('Every price as a table').click();
  await expect(past.getByRole('row')).toHaveCount(6);
  await page.keyboard.press('Tab');
  await expect(chart).toBeFocused();
  await page.keyboard.press('End');
  await expect(chart.getByRole('status')).toContainText('₹1,299');
  for (let i = 0; i < 15; i++) await page.keyboard.press('ArrowLeft');
  await expect(chart.getByRole('status')).toContainText('₹1,199');
  await page.getByRole('radio', { name: 'Moss' }).check();
  await expect(past.getByText('The price has been the same since')).toBeVisible();
  await expect(chart).toBeHidden();
});
