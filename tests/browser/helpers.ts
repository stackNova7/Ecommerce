import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { adminUrl, connect } from '../../scripts/database.ts';
import { makeStaff } from '../../scripts/people.ts';

export const browserDatabase = () => {
  const url = new URL(adminUrl);
  url.pathname = '/zuno_browser';
  return url.toString();
};

/** Signs in the way a customer does, reading the code from the laptop's email page. */
export async function signIn(page: Page, email: string) {
  // Every test comes from the same address, and together they sign in more often than one address may.
  const { client } = await connect(browserDatabase());
  await client.query(`delete from rate_limits where key like 'login-%:ip:%'`);
  await client.end();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByText(`We sent a code to ${email}`)).toBeVisible();
  await page.getByLabel('6-digit code').fill(await readCode(page, email));
  await page.getByRole('button', { name: 'Sign in' }).click();
}

export async function readCode(page: Page, email: string) {
  const inbox = await page.context().newPage();
  await inbox.goto('/dev/emails');
  const subject = inbox.locator('li', { hasText: email }).getByRole('heading').first();
  const code = (await subject.innerText()).slice(0, 6);
  await inbox.close();
  return code;
}

export async function promote(email: string) {
  const { client, db } = await connect(browserDatabase());
  await makeStaff(db, email, 'owner');
  await client.end();
}

/** Signs in as the owner and opens an admin page. Answers with the owner's email. */
export async function openAsOwner(page: Page, name: string, path: string) {
  const email = `${name}-${Date.now()}@example.com`;
  await page.goto('/login');
  await signIn(page, email);
  await expect(page).toHaveURL(/\/account/);
  await promote(email);
  await page.goto(path);
  // The page can be used once its script has started.
  await expect(page.locator('astro-island[ssr]')).toHaveCount(0);
  return email;
}

export async function makeSignInOlder(email: string, hours: number) {
  const { client } = await connect(browserDatabase());
  await client.query(
    `update sessions set created_at = now() - make_interval(hours => $2)
     where user_id = (select id from users where email = $1)`,
    [email, hours],
  );
  await client.end();
}

/** Fails if the page can be pushed sideways or a control is too small for a thumb. */
export async function checkLayout(page: Page) {
  // A phone browser widens its own window to fit, so the real screen width is passed in.
  const faults = await page.evaluate((screen) => {
    const list: string[] = [];
    const extra = document.documentElement.scrollWidth - screen;
    if (extra > 0) list.push(`page is ${extra}px too wide`);
    for (const control of document.querySelectorAll<HTMLElement>('a, button, input, select, summary')) {
      // Pressing the words beside a box works too, so the whole label counts.
      const area = control.matches('[type=checkbox], [type=radio]') ? control.closest('label')! : control;
      const box = area.getBoundingClientRect();
      if (!box.width || control.closest('.skip')) continue;
      if (box.height < 43.5)
        list.push(`${control.textContent?.trim() || control.id} is ${box.height}px high`);
    }
    for (const image of document.images) {
      if (image.complete && image.naturalWidth === 0) list.push(`broken picture ${image.src}`);
    }
    return list;
  }, page.viewportSize()!.width);
  expect(faults).toEqual([]);
}
