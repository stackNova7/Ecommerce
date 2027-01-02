import { expect, test } from '@playwright/test';
import { checkLayout, openAsOwner } from './helpers.ts';
import { arrive, buy, emailFor, makeRoom } from './ordering.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  await makeRoom();
});
test.afterEach(() => expect(problems).toEqual([]));

test('a buyer writes a review, the store answers it, and hides it when it breaks the rules', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(90_000); // Buys something, and the owner signs in.
  const words = `Warm in the hand. ${info.project.name} ${Date.now()}`;
  // A finished product page is kept for a minute, and a version nobody asked for before is not.
  const product = () => `/p/stoneware-mugs-pair?v=LOOK-${Date.now()}`;
  const number = await buy(page, emailFor('review', info.project.name));
  await page.goto(`/orders/${number}/review`);
  await expect(page.getByText('You can write a review once the order has arrived.')).toBeVisible();
  await arrive(number);
  await page.goto(`/orders/${number}`);
  await page.getByRole('link', { name: 'Write a review' }).click();

  const form = page.getByRole('form', { name: /^Stoneware mugs/ });
  await expect(form.getByLabel('Your name in the review')).toHaveValue('Asha');
  const publish = form.getByRole('button', { name: 'Publish the review' });
  await publish.click();
  const first = form.getByRole('radio', { name: '1 star' });
  await expect(first).toBeFocused();
  await expect(first).toHaveAccessibleDescription('Choose how many stars.');
  await checkLayout(page);
  // The arrow keys choose as well.
  await form.getByRole('radio', { name: '3 stars' }).check();
  await page.keyboard.press('ArrowRight');
  await expect(form.getByRole('radio', { name: '4 stars' })).toBeChecked();
  await form.getByLabel('What is it like?').fill(words);
  await publish.click();
  await expect(form.getByRole('status')).toContainText('Your review is on the product page');
  await expect(form.getByRole('status')).toBeFocused();
  await checkLayout(page);

  await page.goto(product());
  const opinion = page.getByRole('region', { name: 'What buyers say' });
  const mine = opinion.getByRole('listitem').filter({ hasText: words });
  await expect(mine.getByRole('img', { name: '4 out of 5 stars' })).toBeVisible();
  await expect(page.getByRole('link', { name: /out of 5, \d+ reviews?$/ })).toBeVisible();
  await checkLayout(page);

  const staff = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  desk.on('pageerror', (error) => problems.push(error.message));
  await openAsOwner(desk, `reviews-${info.project.name}`, '/admin/reviews');
  const row = desk.getByRole('listitem').filter({ hasText: words });
  await row.getByText('Answer', { exact: true }).click();
  await row.getByLabel('Answer, for everyone to read').fill('Thank you, Asha.');
  await checkLayout(desk);
  await row.getByRole('button', { name: 'Save the answer' }).click();
  await expect(row.getByText('ZUNO answers')).toBeVisible();

  await page.goto('/p/stoneware-mugs-pair/reviews');
  await expect(page.getByRole('listitem').filter({ hasText: words })).toContainText('Thank you, Asha.');
  await checkLayout(page);

  await row.getByText('Hide it', { exact: true }).click();
  const hide = row.getByRole('button', { name: 'Hide the review' });
  await hide.click();
  const why = row.getByLabel('Why');
  await expect(why).toBeFocused();
  await expect(why).toHaveAccessibleDescription('Choose why.');
  await checkLayout(desk);
  await why.selectOption('It advertises something else');
  await hide.click();
  await expect(row.getByRole('status')).toContainText('Hidden, because it advertises something else');
  await page.goto(product());
  await expect(page.getByText(words)).toHaveCount(0);

  await page.goto(`/orders/${number}/review`);
  await expect(form.getByRole('status')).toContainText('We have hidden this review.');
  await checkLayout(page);
  await form.getByRole('button', { name: 'Delete it' }).click();
  await expect(form.getByRole('status')).toContainText('Your review is deleted.');
  await expect(publish).toBeVisible();
  await staff.close();
});
