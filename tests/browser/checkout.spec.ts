import { expect, test, type Page } from '@playwright/test';
import { connect } from '../../scripts/database.ts';
import { browserDatabase, checkLayout, signIn } from './helpers.ts';

const problems: string[] = [];
test.beforeEach(async ({ page }) => {
  problems.length = 0;
  page.on('pageerror', (error) => problems.push(error.message));
  // All tests come from one address, and it may place only so many orders in an hour.
  await change(`delete from rate_limits where key like 'order:ip:%'`);
});
test.afterEach(() => expect(problems).toEqual([]));

/** Acts out what a test cannot wait for. */
async function change(query: string, ...values: unknown[]) {
  const { client } = await connect(browserDatabase());
  await client.query(query, values);
  await client.end();
}

const header = (page: Page) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Cart/ });
const payButton = (page: Page) => page.getByRole('button', { name: /^Pay ₹/ });
const news = (page: Page) => page.getByRole('status').getByRole('heading');
const window_ = (page: Page) => page.getByRole('dialog', { name: /to ZUNO$/ });
const pressIn = (page: Page, name: string) =>
  window_(page).getByRole('button', { name, exact: true }).click();

async function goToCheckout(page: Page, path = '/p/stoneware-mugs-pair') {
  await page.goto(path);
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await page.getByRole('link', { name: 'View cart' }).click();
  await page.getByRole('link', { name: 'Go to checkout' }).click();
  await expect(page.getByRole('heading', { name: 'Your order' })).toBeVisible();
}
async function fillAddress(page: Page) {
  await page.getByLabel('Full name').fill('Asha Rao');
  await page.getByLabel('Mobile number').fill('98765 43210');
  await page.getByLabel('Pincode').fill('560038');
  await page.getByLabel('House, building and street').fill('12, 4th Cross, Indiranagar');
  await page.getByLabel('City or town').fill('Bengaluru');
}
const emailFor = (name: string, project: string) => `${name}-${project}-${Date.now()}@example.com`;
const numberOf = (page: Page) => /ZN\d{8}/.exec(page.url())![0];
const razorpayOrder = async (page: Page) => {
  const answer = await page.request.get(`/api/orders/${numberOf(page)}`);
  const { order } = (await answer.json()) as { order: { payment: { razorpayOrderId: string } } };
  return order.payment.razorpayOrderId;
};

test('a guest checks out, pays at the second try and finds the order again', async ({
  page,
  browser,
  baseURL,
}, info) => {
  test.slow();
  const email = emailFor('guest', info.project.name);
  await goToCheckout(page);
  await checkLayout(page);
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  await expect(page.getByLabel('Email')).toBeFocused();
  await expect(page.getByText('Enter an email address, such as name@example.com.')).toBeVisible();
  await expect(page.getByText('Enter a 10-digit mobile number')).toBeVisible();
  await checkLayout(page);

  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  await expect(page.getByLabel('State')).toHaveValue('Karnataka');
  await expect(page.getByRole('row', { name: 'Delivery to 560038' })).toContainText('₹49');
  await expect(page.getByRole('row', { name: 'You pay' })).toContainText('₹1,648');
  await payButton(page).click();
  await expect(window_(page)).toContainText('Pay ₹1,648 to ZUNO');
  await pressIn(page, 'Let the payment fail');
  await expect(window_(page).getByRole('alert')).toHaveText('Payment failed. You can try again.');
  await checkLayout(page);
  await pressIn(page, 'Pay');

  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
  await expect(page.getByText('It arrives in 2 to 3 days.')).toBeVisible();
  await expect(page.getByRole('row', { name: 'Total' })).toContainText('₹1,648');
  await expect(header(page)).toHaveText('Cart');
  await checkLayout(page);

  // Somewhere else the link alone shows nothing. The email of the order does.
  const context = await browser.newContext({ baseURL: baseURL!, viewport: page.viewportSize() });
  const other = await context.newPage();
  await other.goto(new URL(page.url()).pathname);
  await expect(other.getByText('Use the email you ordered with.')).toBeVisible();
  await signIn(other, email);
  await expect(other.getByRole('heading', { name: 'Thank you, your order is confirmed' })).toBeVisible();
  await other.goto('/account');
  await expect(other.getByRole('listitem').filter({ hasText: numberOf(page) })).toContainText('Confirmed');
  await checkLayout(other);
  await context.close();
});

test('an order can be paid from its own page, also when the answer gets lost', async ({ page }, info) => {
  test.slow();
  await goToCheckout(page);
  await page.getByLabel('Email').fill(emailFor('later', info.project.name));
  await fillAddress(page);
  await payButton(page).click();
  await expect(window_(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(news(page)).toHaveText('Finish your payment');
  await expect(page.getByText(/We keep these items for you until \d/)).toBeVisible();
  await checkLayout(page);

  // Going back keeps what was typed, and its own order does not count as sold out.
  await page.getByRole('link', { name: 'Change your cart' }).click();
  await page.getByRole('link', { name: 'Go to checkout' }).click();
  await expect(page.getByLabel('Full name')).toHaveValue('Asha Rao');
  await payButton(page).click();
  await pressIn(page, 'Close');
  await expect(news(page)).toHaveText('Finish your payment');

  // The first try to tell the store does not get through.
  await page.route('**/api/orders/*/payment', (route) => route.abort(), { times: 1 });
  await payButton(page).click();
  await pressIn(page, 'Pay');
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
});

test('a payment made on another device shows up by itself', async ({ page, baseURL }, info) => {
  await goToCheckout(page);
  await page.getByLabel('Email').fill(emailFor('phone', info.project.name));
  await fillAddress(page);
  await payButton(page).click();
  await pressIn(page, 'Close');
  await expect(news(page)).toHaveText('Finish your payment');
  await page.request.post('/api/laptop-razorpay/pay', {
    data: { orderId: await razorpayOrder(page), succeeds: true },
    headers: { origin: baseURL! },
  });
  await expect(news(page)).toHaveText('Thank you, your order is confirmed', { timeout: 10_000 });
  await expect(header(page)).toHaveText('Cart');
});

test('a payment window that does not open says so', async ({ page }, info) => {
  await goToCheckout(page);
  await page.getByLabel('Email').fill(emailFor('blocked', info.project.name));
  await fillAddress(page);
  await page.route('**/laptop-payment*.js', (route) => route.abort());
  await payButton(page).click();
  await expect(page.getByRole('alert')).toContainText('The payment window did not open.');
  await page.unroute('**/laptop-payment*.js');
  await page.reload();
  await payButton(page).click();
  await pressIn(page, 'Close');

  // Its time runs out.
  await change(
    `update orders set pay_by = now() - interval '1 minute', check_at = now() where number = $1`,
    numberOf(page),
  );
  await expect(news(page)).toHaveText('This order is closed', { timeout: 10_000 });
  await expect(payButton(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Go to your cart' })).toBeVisible();
  await checkLayout(page);
});

test("Razorpay's own window is asked for the right payment, and may vanish", async ({ page }, info) => {
  await goToCheckout(page);
  const email = emailFor('real', info.project.name);
  await page.getByLabel('Email').fill(email);
  await fillAddress(page);
  // The store answers as it does with real keys, and this script takes the place of Razorpay's.
  await page.route('**/api/checkout', async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as { payment: object };
    await route.fulfill({ json: { ...json, payment: { ...json.payment, isLaptop: false } } });
  });
  await page.route('https://checkout.razorpay.com/v1/checkout.js', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.Razorpay = class {
        constructor(options) { sessionStorage.setItem('asked', JSON.stringify(options)); }
        open() {
          const frame = document.createElement('div');
          frame.className = 'razorpay-container';
          document.body.append(frame);
          setTimeout(() => (frame.style.display = 'none'), 700);
        }
      };`,
    }),
  );
  await payButton(page).click();
  await expect(news(page)).toHaveText('Finish your payment', { timeout: 10_000 });
  const asked = JSON.parse((await page.evaluate(() => sessionStorage.getItem('asked')))!) as object;
  expect(asked).toMatchObject({
    key: 'rzp_test_laptop',
    amount: 164800,
    currency: 'INR',
    order_id: await razorpayOrder(page),
    prefill: { name: 'Asha Rao', email, contact: '+919876543210' },
    theme: { color: expect.stringMatching(/^#[0-9a-f]{6}$/) as unknown },
  });
});

test('a signed-in shopper uses a saved address and hears when a coupon stops', async ({ page }, info) => {
  test.slow();
  const email = emailFor('ravi', info.project.name);
  const code = `CO${Date.now().toString(36).toUpperCase()}${info.project.name === 'phone' ? 'P' : 'L'}`;
  await change(
    `insert into coupons (code, kind, value, starts_at) values ($1, 'percent', 10, now() - interval '1 day')`,
    code,
  );
  await page.goto('/login?next=/checkout');
  await signIn(page, email);
  await expect(page.getByText('Your cart is empty')).toBeVisible();
  await goToCheckout(page);
  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByLabel('Save this address to my account')).toBeChecked();
  await fillAddress(page);
  await page.getByLabel('Pincode').fill('5600');
  await page.getByRole('button', { name: /^Pay/ }).click();
  await expect(page.getByLabel('Pincode')).toBeFocused();
  await expect(page.getByText('Enter a 6-digit pincode')).toBeVisible();
  await page.getByLabel('Pincode').fill('999999');
  await expect(page.getByRole('row', { name: 'Delivery to 999999' })).toContainText('Not available');
  await page.getByRole('button', { name: 'Pay', exact: true }).click();
  await expect(page.getByLabel('Pincode')).toBeFocused();
  await page.getByLabel('Pincode').fill('110001');
  await page.getByLabel('State').selectOption('Delhi');
  await expect(page.getByRole('row', { name: 'Delivery to 110001' })).toBeVisible();
  await fillAddress(page);
  await payButton(page).click();
  await pressIn(page, 'Pay');
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');

  await page.request.post('/api/cart/items', {
    data: { sku: 'NTB-A5-3', quantity: 2 },
    headers: { origin: new URL(page.url()).origin },
  });
  await page.request.put('/api/cart/coupon', {
    data: { code },
    headers: { origin: new URL(page.url()).origin },
  });
  await page.goto('/checkout');
  await expect(page.getByRole('radio', { name: /Asha Rao/ })).toBeChecked();
  await expect(page.getByLabel('Full name')).toHaveCount(0);
  await expect(page.getByRole('row', { name: `Coupon ${code}` })).toContainText('−₹179.80');
  await page.getByRole('radio', { name: 'Another address' }).check();
  await expect(page.getByLabel('Full name')).toBeVisible();
  await page.getByRole('radio', { name: /Asha Rao/ }).check();
  await checkLayout(page);

  await change('update coupons set is_active = false where code = $1', code);
  await payButton(page).click();
  await expect(page.getByRole('alert')).toContainText('Remove the coupon to go on.');
  await expect(page.getByRole('row', { name: 'You pay' })).toContainText('₹1,847');
  await checkLayout(page);
  await page.getByRole('button', { name: 'Remove coupon' }).click();
  await expect(payButton(page)).toBeFocused();
  await payButton(page).click();
  await pressIn(page, 'Pay');
  await expect(news(page)).toHaveText('Thank you, your order is confirmed');
  await page.goto('/account');
  const orders = page.getByRole('region', { name: 'Your orders' });
  await expect(orders.getByRole('listitem')).toHaveCount(2);
  await checkLayout(page);
});
