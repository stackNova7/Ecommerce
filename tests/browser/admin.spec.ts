import { expect, test, type Page } from '@playwright/test';
import { checkLayout, promote, signIn } from './helpers.ts';

const problems: string[] = [];
test.beforeEach(({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
});
test.afterEach(() => expect(problems).toEqual([]));

/** Signs in as the owner and opens an admin page. */
async function openAsOwner(page: Page, name: string, path: string) {
  const email = `${name}-${Date.now()}@example.com`;
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/account/);
  await promote(email);
  await page.goto(path);
}

test('the owner adds a product with two options and photos, and finds it by search', async ({
  page,
}, info) => {
  test.slow();
  const name = `Canvas backpack ${info.project.name}`;
  await openAsOwner(page, `adds-${info.project.name}`, '/admin');
  await page.getByRole('link', { name: 'Add a product' }).click();

  // Nothing is filled in yet, so the first field that needs it gets the cursor.
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('alert')).toContainText('Some fields need another look.');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();

  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Department').selectOption({ label: 'Travel' });
  await page.getByLabel('Description', { exact: true }).fill('A padded pocket for a 15-inch laptop.');
  await page.getByLabel('Add photos').setInputFiles(['public/samples/mugs.webp', 'public/samples/lamp.webp']);
  await expect(page.getByLabel('What photo 2 shows')).toBeVisible();

  await page.getByRole('checkbox', { name: 'Colour' }).check();
  await page.getByRole('checkbox', { name: 'Size' }).check();
  await expect(page.getByRole('checkbox', { name: 'Capacity' })).toBeDisabled();
  for (const [index, [colour, size, price, stock]] of [
    ['Olive', 'Small', '1,499', '4'],
    ['Olive', 'Large', '1799.50', '0'],
  ].entries()) {
    if (index) await page.getByRole('button', { name: 'Add a version' }).click();
    const version = page.locator('.version').nth(index);
    await version.getByLabel('Colour', { exact: true }).fill(colour!);
    await version.getByLabel('Size').fill(size!);
    await version.getByLabel(/^Price/).fill(price!);
    await version.getByLabel('Stock on hand').fill(stock!);
  }
  await page.getByLabel('Version in the photo').nth(1).selectOption({ label: 'Olive, Large' });
  await page.getByLabel('Status').selectOption({ label: 'On sale' });
  await checkLayout(page);
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel('SKU').first()).toHaveValue(/^CAN-BAC-OLI-SMA/);

  // One letter is missing, the way people type on a phone.
  await page.goto(`/shop?q=${encodeURIComponent(name.replace('backpack', 'bakpack'))}`);
  await page.getByRole('link', { name }).click();
  await expect(page.getByText('Only 4 left')).toBeVisible();
  await page.getByRole('radio', { name: 'Large' }).check();
  await expect(page.getByText('Sold out')).toBeVisible();
  await expect(page.locator('[data-picture="1"]')).toBeVisible();
  await expect(page.getByRole('row', { name: /^Price/ })).toContainText('₹1,799.50');
  await checkLayout(page);
});

test('the owner adds a department with its own filter', async ({ page }, info) => {
  test.slow();
  const name = `Garden ${info.project.name}`;
  await openAsOwner(page, `department-${info.project.name}`, '/admin/departments');
  await page.getByRole('button', { name: 'Add a department' }).click();
  await page.getByLabel('Name', { exact: true }).last().fill(name);
  await page.getByRole('button', { name: 'Add a detail' }).last().click();
  const detail = page.getByRole('region', { name: 'Detail 1' });
  await detail.getByLabel('Detail', { exact: true }).fill('Plant');
  const plant = page.getByRole('region', { name: 'Plant' });
  await plant.getByLabel('List').fill('Seeds, Pots');
  await checkLayout(page);
  await page.getByRole('button', { name: 'Save department' }).last().click();
  const saved = page.locator('summary', { hasText: name });
  await expect(saved).toContainText('0 products');
  await saved.click();
  await expect(page.getByRole('region', { name: 'Plant' }).getByLabel('List')).toHaveValue('Seeds, Pots');
  await checkLayout(page);
});
