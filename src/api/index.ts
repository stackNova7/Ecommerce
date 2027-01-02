import { Hono } from 'hono';
import { createLogin } from '../auth/login.ts';
import { withDb } from '../db/client.ts';
import { readDelivery } from '../db/queries/delivery.ts';
import { logError } from '../services/log.ts';
import { adminBusiness } from './admin-business.ts';
import { adminComplaints } from './admin-complaints.ts';
import { adminCoupons } from './admin-coupons.ts';
import { adminDelivery } from './admin-delivery.ts';
import { adminOrders } from './admin-orders.ts';
import { adminReports } from './admin-reports.ts';
import { adminReturns } from './admin-returns.ts';
import { adminStaff } from './admin-staff.ts';
import { admin, laptopPhotos } from './admin.ts';
import { cart } from './cart.ts';
import { checkout } from './checkout.ts';
import { complaints } from './complaints.ts';
import { problem } from './errors.ts';
import { laptopRazorpay } from './laptop-razorpay.ts';
import { login } from './login.ts';
import { orders } from './orders.ts';
import { razorpayNotifications } from './razorpay.ts';
import { adminReviews, reviews } from './reviews.ts';
import { shopper } from './shopper.ts';
import type { ApiEnv } from './types.ts';

export const api = new Hono<ApiEnv>();

// These come from Razorpay's servers and not from our pages, so they are taken before the check below.
api.route('/razorpay', razorpayNotifications);
api.route('/laptop-razorpay', laptopRazorpay);

api.use(async (c, next) => {
  // Changes are accepted only from our own pages, so another site cannot act for a signed-in user.
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    const sameSite = c.req.header('origin') === new URL(c.req.url).origin;
    // A plain form on another site cannot send these types without asking us first.
    const type = c.req.header('content-type') ?? '';
    const expected = type.startsWith('application/json') || type.startsWith('image/');
    if (!sameSite || !expected) return problem(c, 403, 'request');
  }
  await next();
  if (!c.res.headers.has('cache-control')) c.header('cache-control', 'private, no-store');
  return;
});

api.get('/delivery/zones', async (c) => {
  const { zones } = await withDb(c.env.DB_CACHED, readDelivery);
  c.header('cache-control', c.env.APP_ENV === 'local' ? 'no-store' : 'public, max-age=60');
  return c.json({ zones });
});

api.route('/', shopper);
api.route('/', checkout);
api.route('/', orders);
api.route('/', reviews);
api.route('/complaints', complaints);
api.route('/cart', cart);
api.route('/login', login);
// Google sends people back here. The login library checks the answer and signs them in.
api.get('/auth/callback/google', (c) =>
  c.env.GOOGLE_CLIENT_ID
    ? withDb(c.env.DB, (db) => createLogin(db, c.env).handler(c.req.raw))
    : problem(c, 404, 'notFound'),
);
api.route('/admin', admin);
api.route('/admin', adminDelivery);
api.route('/admin', adminCoupons);
api.route('/admin', adminBusiness);
api.route('/admin', adminOrders);
api.route('/admin', adminReturns);
api.route('/admin', adminComplaints);
api.route('/admin', adminReviews);
api.route('/admin', adminStaff);
api.route('/admin', adminReports);
api.route('/photos', laptopPhotos);

api.all('*', (c) => problem(c, 404, 'notFoundTitle'));
api.onError((error, c) => {
  logError(`API error ${c.req.method} ${new URL(c.req.url).pathname}`, error);
  return problem(c, 500, 'title');
});
