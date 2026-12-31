import { expect, test, type Page } from '@playwright/test';
import { checkLayout, openAsOwner, signIn } from './helpers.ts';

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

test('the owner adds, changes and removes a delivery area', async ({ page }, info) => {
  test.slow();
  // Other tests use the areas that begin with 56 and 57, so this one has pincodes of its own.
  const prefix = info.project.name === 'phone' ? '5911' : '5912';
  const name = `Hill towns ${info.project.name}`;
  await openAsOwner(page, `delivery-${info.project.name}`, '/admin/delivery');
  await expect(page.getByText('Bengaluru area')).toBeVisible();
  await checkLayout(page);

  await page.getByRole('button', { name: 'Add an area' }).click();
  const form = page.getByRole('region', { name: 'Add an area' });
  await form.getByRole('button', { name: 'Save area' }).click();
  await expect(form.getByLabel('Area name')).toBeFocused();
  await form.getByLabel('Area name').fill(name);
  await form.getByLabel('Pincodes begin with').fill(`${prefix}, 600`);
  await form.getByLabel('Charge (₹)').fill('89.50');
  await form.getByLabel('Fewest days').fill('4');
  await form.getByLabel('Most days').fill('7');
  await form.getByRole('button', { name: 'Save area' }).click();
  await expect(form.getByText('600 is not only in Karnataka.')).toBeVisible();
  await expect(form.getByLabel('Pincodes begin with')).toBeFocused();
  await checkLayout(page);
  await form.getByLabel('Pincodes begin with').fill(prefix);
  await form.getByRole('button', { name: 'Save area' }).click();

  const area = page.locator('details', { hasText: name });
  await expect(area.locator('summary')).toContainText('₹89.50, 4 to 7 days');
  await page.getByLabel('Pincode', { exact: true }).fill(`${prefix}01`);
  await expect(page.getByText(`${prefix}01 (Karnataka) is in ${name}. Delivery: ₹89.50.`)).toBeVisible();

  // A shopper there pays the new charge.
  const charge = async () => {
    const added = await page.request.post('/api/cart/items', {
      data: { sku: 'NTB-A5-3', pincode: `${prefix}01` },
      headers: { origin: new URL(page.url()).origin },
    });
    return (await added.json()).cart.delivery;
  };
  expect(await charge()).toMatchObject({ status: 'served', chargePaise: 8950 });

  await area.locator('summary').click();
  await area.getByLabel('Deliver to this area').uncheck();
  await area.getByRole('button', { name: 'Save area' }).click();
  await expect(area.locator('summary')).toContainText('No delivery');
  expect(await charge()).toEqual({ status: 'not_served' });

  await area.getByRole('button', { name: 'Remove area' }).click();
  await expect(area.getByText('will be gone')).toBeVisible();
  await checkLayout(page);
  await area.getByRole('button', { name: `Remove ${name}` }).click();
  await expect(area).toHaveCount(0);
  await expect(page.getByText(`${prefix}01 (Karnataka) is in Rest of Karnataka.`)).toBeVisible();
});

const card = (page: Page, name: string) => page.getByRole('listitem').filter({ hasText: name });

test('a shopper saves, changes and deletes addresses', async ({ page }, info) => {
  const email = `address-${info.project.name}-${Date.now()}@example.com`;
  await page.goto('/account');
  await signIn(page, email);
  await expect(page.getByText('Save an address and checkout fills itself in.')).toBeVisible();

  await page.getByRole('button', { name: 'Add an address' }).click();
  await expect(page.getByLabel('Full name')).toBeFocused();
  await page.getByLabel('Full name').fill('Asha Rao');
  await page.getByLabel('Mobile number').fill('12345');
  await page.getByLabel('Pincode').fill('560001');
  await expect(page.getByLabel('State')).toHaveValue('Karnataka');
  await page.getByLabel('House, building and street').fill('12, 4th Cross');
  await page.getByLabel('City or town').fill('Bengaluru');
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(page.getByText('Enter a 10-digit mobile number')).toBeVisible();
  await expect(page.getByLabel('Mobile number')).toBeFocused();
  await checkLayout(page);
  await page.getByLabel('Mobile number').fill('+91 98765 43210');
  await expect(page.getByText('Enter a 10-digit mobile number')).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(card(page, 'Asha Rao')).toContainText('9876543210');

  await page.getByRole('button', { name: 'Add an address' }).click();
  await page.getByLabel('Full name').fill('Ravi Rao');
  await page.getByLabel('Mobile number').fill('9123456789');
  await page.getByLabel('Pincode').fill('110001');
  await expect(page.getByLabel('State')).toHaveValue('Delhi');
  await page.getByLabel('House, building and street').fill('5 Janpath');
  await page.getByLabel('City or town').fill('New Delhi');
  await page.getByLabel('Make this my default address').check();
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(card(page, 'Ravi Rao')).toContainText('Default');
  await expect(card(page, 'Ravi Rao')).toContainText("We don't deliver to 110001 yet.");
  await expect(card(page, 'Asha Rao')).not.toContainText('Default');
  await checkLayout(page);

  await page.getByRole('button', { name: 'Edit the address of Asha Rao, Bengaluru' }).click();
  await page.getByLabel('Area or landmark (optional)').fill('Near the park');
  await page.getByRole('button', { name: 'Save address' }).click();
  await expect(card(page, 'Asha Rao')).toContainText('Near the park');

  await page.getByRole('button', { name: 'Delete the address of Ravi Rao, New Delhi' }).click();
  await expect(card(page, 'Ravi Rao')).toHaveCount(0);
  await page.getByRole('button', { name: 'Put it back' }).click();
  await expect(card(page, 'Ravi Rao')).toContainText('Default');

  await page.reload();
  await expect(card(page, 'Asha Rao')).toContainText('Near the park');
  await expect(card(page, 'Ravi Rao')).toContainText('Default');
});
