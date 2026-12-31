import { expect, test, type Page } from '@playwright/test';
import { browserDatabase, checkLayout, promote, signIn } from './helpers.ts';
import { connect } from '../../scripts/database.ts';
import { makeXlsx } from './xlsx.ts';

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
  // The page can be used once its script has started.
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
}

test('the owner adds a product with two options and photos, and finds it by search', async ({
  page,
}, info) => {
  test.slow();
  const name = `Canvas lampshade ${info.project.name}`;
  await openAsOwner(page, `adds-${info.project.name}`, '/admin');
  await page.getByRole('link', { name: 'Add a product' }).click();

  // Nothing is filled in yet, so the first field that needs it gets the cursor.
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(page.getByRole('alert')).toContainText('Some fields need another look.');
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused();

  await page.getByLabel('Name', { exact: true }).fill(name);
  // The other tests count the products in Travel, so this one is in Lighting.
  await page.getByLabel('Department').selectOption({ label: 'Lighting' });
  await page.getByLabel('Description', { exact: true }).fill('A shade that softens a bright bulb.');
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
  await expect(page.getByLabel('SKU').first()).toHaveValue(/^CAN-LAM-OLI-SMA/);

  // One letter is missing, the way people type on a phone.
  await page.goto(`/shop?q=${encodeURIComponent(name.replace('lampshade', 'lampshde'))}`);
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

test('the owner uploads a spreadsheet of 200 rows', async ({ page }, info) => {
  test.slow();
  const mark = info.project.name.toUpperCase();
  await openAsOwner(page, `sheet-${info.project.name}`, '/admin/import');
  const choose = async (name: string, content: Buffer) =>
    page.getByLabel('Choose a file').setInputFiles({ name, mimeType: '', buffer: content });

  await choose('photo.xlsx', Buffer.from('PK not really a spreadsheet'));
  await expect(page.getByRole('alert')).toContainText('We could not read that file.');

  // 100 products in two sizes. Three rows have a mistake.
  const titles = ['SKU', 'Name', 'Department', 'Price', 'MRP', 'Stock', 'Size', 'Country of origin', 'Shelf'];
  const rows = Array.from({ length: 200 }, (_, n) => {
    const name = `Travel pouch ${mark} ${Math.floor(n / 2) + 1}`;
    return [
      `${mark}-${n + 1}`,
      name,
      'Travel',
      249.5 + n,
      999,
      n % 7,
      n % 2 ? 'Large' : 'Small',
      'India',
      'B2',
    ];
  });
  const wrong = rows.map((row) => [...row]);
  wrong[9]![3] = 'ask';
  wrong[50]![2] = 'Bags';
  wrong[199]![0] = `${mark}-1`;
  await choose('wrong.xlsx', makeXlsx([titles, ...wrong]));
  await expect(page.getByRole('heading', { name: 'wrong.xlsx: 200 rows' })).toBeFocused();
  await expect(page.getByText('These columns are not used: Shelf.')).toBeVisible();
  const problem = (row: number) => page.getByRole('row', { name: new RegExp(`^${row} `) });
  await expect(problem(11)).toContainText('Enter a price in rupees');
  await expect(problem(52)).toContainText('There is no department called Bags.');
  await expect(problem(201)).toContainText('Row 2 has the same SKU.');
  await expect(page.getByRole('button', { name: 'Import 97 products' })).toBeVisible();
  await checkLayout(page);

  await choose('pouches.xlsx', makeXlsx([titles, ...rows]));
  await page.getByRole('button', { name: 'Import 100 products' }).click();
  await expect(page.getByText('Done. 100 products added and 0 changed.')).toBeVisible({ timeout: 15_000 });
  await checkLayout(page);

  const { client } = await connect(browserDatabase());
  const saved = await client.query(
    `select v.sku, p.name_en, v.price_paise, v.mrp_paise, s.on_hand, v.options->>'size' as size, p.status
     from variants v join products p on p.id = v.product_id join stock s on s.variant_id = v.id
     where v.sku like $1 order by split_part(v.sku, '-', 2)::int`,
    [`${mark}-%`],
  );
  await client.end();
  expect(saved.rows).toEqual(
    rows.map(([sku, name, , price, , stock, size]) => ({
      sku,
      name_en: name,
      price_paise: Number(price) * 100,
      mrp_paise: 99900,
      on_hand: stock,
      size,
      status: 'draft',
    })),
  );

  // The same products again, now as a .csv file with new prices only.
  await choose('prices.csv', Buffer.from(`SKU;Price\r\n${mark}-1;299\r\n${mark}-2;"1,099"\r\n`));
  await expect(page.getByText('MRP cannot be lower')).toBeVisible();
  await choose('prices.csv', Buffer.from(`SKU;Price\r\n${mark}-1;299\r\n${mark}-2;"899"\r\n`));
  await page.getByRole('button', { name: 'Import 1 product' }).click();
  await expect(page.getByText('Done. 0 products added and 1 changed.')).toBeVisible();
  await page.getByRole('link', { name: 'See all products' }).click();
  await page.getByLabel('Find a product').fill(`${mark}-2`);
  await expect(page.getByRole('row', { name: new RegExp(`${mark}-2 `) })).toContainText('₹899');
});
