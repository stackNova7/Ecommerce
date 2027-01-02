import { expect, test, type Browser, type Page } from '@playwright/test';
import { checkLayout, openAsOwner } from './helpers.ts';
import { buy, change, emailFor, makeRoom, news, packAndSend } from './ordering.ts';

/* What the owner reads and decides: reports, customers, staff and the change log. */

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  await makeRoom();
});
test.afterEach(() => expect(problems).toEqual([]));

async function openDesk(page: Page, browser: Browser, baseURL: string, name: string, path: string) {
  const staff = await browser.newContext({ baseURL, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  desk.on('pageerror', (error) => problems.push(error.message));
  await openAsOwner(desk, name, path);
  return desk;
}

test('an online order goes the whole way, and the money adds up in admin', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(150_000); // Everything that can happen to one order.
  const email = emailFor('whole', info.project.name);
  const number = await buy(page, email);
  const desk = await openDesk(
    page,
    browser,
    baseURL!,
    `office-${info.project.name}`,
    `/admin/orders/${number}`,
  );
  const status = desk.locator('.news').getByRole('heading');
  await packAndSend(desk);
  await desk.getByRole('button', { name: 'Mark as delivered' }).click();
  await expect(status).toHaveText('Delivered');

  await page.reload();
  await expect(news(page)).toHaveText('Your order has arrived');
  await page.getByRole('link', { name: 'Send something back' }).click();
  await page.getByLabel('Why').selectOption('I do not need it after all');
  await page.getByRole('button', { name: 'Ask for the return' }).click();
  await expect(page.getByRole('region', { name: 'Your return' })).toContainText(
    'We are looking at your request',
  );

  await desk.goto('/admin/returns');
  await desk.getByRole('link', { name: number }).click();
  await desk.getByRole('button', { name: 'Accept the return' }).click();
  await desk.getByRole('button', { name: 'It has arrived' }).click();
  await desk.getByLabel(/^How is it: Stoneware mugs/).selectOption('Good, sell it again');
  await desk.getByRole('button', { name: 'Finish the check' }).click();
  await expect(status).toHaveText('Checked, the refund is next');
  await desk.goto('/admin/refunds');
  const row = desk.getByRole('listitem').filter({ hasText: number });
  await row.getByRole('button', { name: 'Send ₹1,599 now' }).click();
  await expect(desk.getByRole('region', { name: 'Sent' }).getByRole('link', { name: number })).toBeVisible();

  // ₹1,648 was paid and ₹1,599 went back, so the delivery charge is what is left.
  await desk.getByRole('link', { name: 'Customers', exact: true }).click();
  await desk.getByLabel('Name, email or phone').fill(email);
  await desk.getByRole('button', { name: 'Search' }).click();
  const customer = desk.getByRole('listitem').filter({ hasText: email });
  await expect(customer).toContainText('₹49 spent');
  await expect(customer).toContainText('1 order');
  await checkLayout(desk);
  await customer.getByRole('link').click();
  await expect(desk.getByText('Orders as a guest')).toBeVisible();
  await expect(desk.getByRole('region', { name: 'Orders' })).toContainText('₹1,599 paid back');
  await checkLayout(desk);

  await desk.getByRole('link', { name: 'Reports' }).click();
  const chart = desk.getByRole('group', { name: /^Sales by day/ });
  await chart.focus();
  await desk.keyboard.press('ArrowLeft');
  await desk.keyboard.press('ArrowRight');
  await expect(chart.locator('output')).toHaveText(/^\d+ \w+: ₹[\d,]+, \d+ orders?$/);
  await expect(desk.getByRole('region', { name: 'Best sellers' })).toContainText('Stoneware mugs, pair');
  await expect(desk.getByRole('region', { name: 'Why things come back' })).toContainText(
    'I do not need it after all',
  );
  await checkLayout(desk);
  await desk.getByRole('link', { name: 'This financial year' }).click();
  await expect(desk.getByRole('heading', { name: 'Sales by month' })).toBeVisible();
  await checkLayout(desk);
  await desk.context().close();
});

test('the owner adds someone to the staff, and the change log has it', async ({ page }, info) => {
  test.slow();
  const owner = await openAsOwner(page, `staff-${info.project.name}`, '/admin/staff');
  const add = page.getByRole('button', { name: 'Add to the staff' });
  await add.click();
  const field = page.getByLabel('Their email');
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await checkLayout(page);
  const email = emailFor('helper', info.project.name);
  await field.fill(email);
  await page.getByLabel('Role', { exact: true }).selectOption('Packer');
  await add.click();
  await expect(page.getByRole('status')).toHaveText(`${email} is now Packer. They get an email.`);
  await expect(page.getByRole('status')).toBeFocused();

  const role = page.getByLabel(`Role of ${email}`);
  await role.selectOption('Support');
  await expect(page.getByRole('status')).toHaveText(`${email} is now Support. They get an email.`);
  await expect(role).toHaveValue('support');
  // Nobody can lock themselves out.
  await expect(page.getByLabel(`Role of ${owner}`)).toHaveCount(0);
  await page.getByRole('button', { name: `Remove ${email}` }).click();
  await expect(page.getByRole('button', { name: 'Yes, remove them' })).toBeFocused();
  await checkLayout(page);
  await page.getByRole('button', { name: 'Yes, remove them' }).click();
  await expect(page.getByRole('status')).toHaveText(`${email} is no longer on the staff.`);

  await page.getByRole('link', { name: 'Change log' }).click();
  const entries = page.getByRole('listitem').filter({ hasText: email });
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(1)).toContainText('Packer → Support');
  await expect(entries.nth(1)).toContainText(owner);
  await checkLayout(page);
  await page.getByRole('navigation', { name: 'What to show' }).getByRole('link', { name: 'Coupon' }).click();
  await expect(entries).toHaveCount(0);
  await checkLayout(page);
});

test('work that the store gave up on can be tried again', async ({ page }, info) => {
  const subject = `Late news for ${info.project.name} ${Date.now()}`;
  await change(
    `insert into jobs (type, key, content, attempts, last_error) values ('email', $1,
       jsonb_build_object('to', 'asha@example.com', 'subject', $1::text, 'text', 'Hello'), 8, 'The email service did not answer')`,
    subject,
  );
  await openAsOwner(page, `stuck-${info.project.name}`, '/admin/reports');
  const row = page.getByRole('listitem').filter({ hasText: subject });
  await expect(row).toContainText('The email service did not answer');
  await checkLayout(page);
  await row.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('status')).toHaveText('That worked.');
  await expect(row).toHaveCount(0);
});
