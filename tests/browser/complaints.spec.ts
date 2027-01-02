import { expect, test } from '@playwright/test';
import { checkLayout, openAsOwner, signIn } from './helpers.ts';
import { buy, emailFor, makeRoom } from './ordering.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  await makeRoom();
});
test.afterEach(() => expect(problems).toEqual([]));

test('a customer complains, the store answers, and they write back', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.setTimeout(90_000); // Buys something and signs in twice.
  const email = emailFor('complaint', info.project.name);
  const order = await buy(page, email);
  await page.getByRole('link', { name: 'Something is wrong? Tell us' }).click();
  await expect(page.getByText('Sign in first, so that our answer reaches you.')).toBeVisible();
  await signIn(page, email);

  await expect(page.getByRole('heading', { name: 'Make a complaint' })).toBeVisible();
  await expect(page.getByLabel('Which order?')).toHaveValue(order);
  const send = page.getByRole('button', { name: 'Send the complaint' });
  await send.click();
  const topic = page.getByLabel('What is it about?');
  await expect(topic).toBeFocused();
  await expect(topic).toHaveAccessibleDescription('Choose what it is about.');
  await checkLayout(page);
  await topic.selectOption('Delivery');
  await page.getByLabel('What happened?').fill('The parcel is late.\nPlease look into it.');
  await send.click();

  await expect(page.getByRole('heading', { name: /^Complaint C\d{8}$/ })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('We have your complaint');
  await expect(page.getByRole('status')).toContainText(`We sent a copy to ${email}.`);
  await checkLayout(page);
  const number = page.url().split('/').at(-1)!;

  const staff = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const desk = await staff.newPage();
  desk.on('pageerror', (error) => problems.push(error.message));
  await openAsOwner(desk, `complaints-${info.project.name}`, '/admin/complaints');
  const row = desk.getByRole('listitem').filter({ hasText: number });
  await expect(row).toContainText('Answer by');
  await checkLayout(desk);
  await row.getByRole('link', { name: number }).click();
  await desk.getByRole('button', { name: 'Say that you are working on it' }).click();
  await expect(desk.getByRole('status')).toContainText('Answered, not solved yet');
  await desk.getByRole('button', { name: 'Send and mark as solved' }).click();
  const answer = desk.getByLabel('Your answer');
  await expect(answer).toBeFocused();
  await expect(answer).toHaveAccessibleDescription('Please fill this in.');
  await checkLayout(desk);
  await answer.fill('It arrives tomorrow. We are sorry.');
  await desk.getByRole('button', { name: 'Send and mark as solved' }).click();
  await expect(desk.getByRole('status')).toContainText('Solved');

  await page.reload();
  await expect(page.getByRole('status')).toContainText(
    'If it is not solved for you, write to us again below.',
  );
  await expect(page.getByRole('listitem').last()).toContainText('It arrives tomorrow.');
  await page.getByLabel('Write to us again').fill('It did not arrive.');
  await page.getByRole('button', { name: 'Send the message' }).click();
  await expect(page.getByRole('heading', { name: 'We have your complaint' })).toBeFocused();
  await checkLayout(page);
  await page.goto('/account');
  await expect(
    page.getByRole('region', { name: 'Your complaints' }).getByRole('link', { name: 'Delivery' }),
  ).toBeVisible();
  await checkLayout(page);
  await staff.close();
});
