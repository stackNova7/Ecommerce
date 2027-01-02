import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { withDb, type Db } from '../db/client.ts';
import { cancelledKey, cancelOrder } from '../db/queries/orders.ts';
import {
  addPackingPhoto,
  changeShipment,
  countOrders,
  findPackingPhoto,
  listStaffOrders,
  markCameBack,
  markDelivered,
  markPacked,
  markSent,
  removePackingPhoto,
  sentEmailKey,
  type StepResult,
} from '../db/queries/packing.ts';
import { fieldProblems } from '../domain/fields.ts';
import {
  CameBackInput,
  groupNames,
  mostPackingPhotos,
  packerGroups,
  PhotoInput,
  ShipmentInput,
} from '../domain/packing.ts';
import { findStaffOrder, viewStaffOrder } from '../services/order-desk.ts';
import { openPrivatePhoto, planUpload } from '../services/photos.ts';
import { keepOnLaptop, ownerJustNow, staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import { sendNow } from './send-now.ts';
import type { ApiEnv } from './types.ts';

export const adminOrders = new Hono<ApiEnv>();
const anyStaff = staffOnly('owner', 'packer', 'support');
const packers = staffOnly('owner', 'packer');
const one = '/orders/:number{ZN\\d{8}}';
type C = Context<ApiEnv>;

/* Looking */

const Wanted = z.object({
  group: z.enum([...groupNames, 'all']).default('to_pack'),
  words: z.string().trim().max(80).default(''),
  skip: z.coerce.number().int().min(0).max(100_000).default(0),
});
adminOrders.get('/orders', anyStaff, async (c) => {
  const wanted = Wanted.safeParse(c.req.query());
  if (!wanted.success) return problem(c, 400, 'request');
  const { group, words, skip } = wanted.data;
  const isPacker = c.var.viewer.role === 'packer';
  const allowed = isPacker ? packerGroups : groupNames;
  const groups = group === 'all' ? allowed : allowed.filter((name) => name === group);
  if (!groups.length) return problem(c, 403, 'staffOnly');
  return withDb(c.env.DB, async (db) => {
    const counts = await countOrders(db);
    return c.json({
      ...(await listStaffOrders(db, { groups, words, byPerson: !isPacker, skip })),
      counts: allowed.map((name) => ({ group: name, count: counts[name] })),
    });
  });
});

const readFor = async (c: C, db: Db) => {
  const role = c.var.viewer.role!;
  const order = await findStaffOrder(db, c.req.param('number')!, role);
  return order && viewStaffOrder(db, c.env, order, role);
};

adminOrders.get(one, anyStaff, async (c) => {
  const order = await withDb(c.env.DB, (db) => readFor(c, db));
  return order ? c.json({ order }) : problem(c, 404, 'notFound');
});

/* Packing and sending. Each answers with the order as it is afterwards. */

const step = async (c: C, work: (db: Db, number: string) => Promise<StepResult>) =>
  withDb(c.env.DB, async (db) => {
    const result = await work(db, c.req.param('number')!);
    switch (result) {
      case 'done':
        return c.json({ order: await readFor(c, db) });
      case 'missing':
        return problem(c, 404, 'notFound');
      case 'changed':
        return problem(c, 409, 'orderChanged');
      case 'too_many':
        return problem(c, 409, 'packingPhotos', { most: mostPackingPhotos });
      case 'no_photos':
        return problem(c, 409, 'noPackingPhotos');
      case 'last_photo':
        return problem(c, 409, 'lastPackingPhoto');
      case 'paying':
        return problem(c, 409, 'beingPaid');
    }
  });

adminOrders.post(`${one}/photos`, packers, async (c) => {
  const input = PhotoInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'photo');
  const { kind, source } = input.data;
  return step(c, (db, number) => addPackingPhoto(db, number, kind, source, c.var.viewer.id));
});
adminOrders.delete(`${one}/photos/:id`, packers, async (c) => {
  const wanted = idOf(c);
  if (!wanted) return problem(c, 404, 'notFound');
  return step(c, (db, number) => removePackingPhoto(db, number, wanted));
});
adminOrders.get(`${one}/photos/:id`, anyStaff, async (c) => {
  const wanted = idOf(c);
  if (!wanted) return problem(c, 404, 'notFound');
  return withDb(c.env.DB, async (db) => {
    const order = await findStaffOrder(db, c.req.param('number'), c.var.viewer.role!);
    const source = order && (await findPackingPhoto(db, order.id, wanted));
    return (source && (await openPrivatePhoto(db, c.env, source))) || problem(c, 404, 'notFound');
  });
});

adminOrders.post(`${one}/pack`, packers, async (c) => {
  const needPhotos = (await planPhoto(c)) !== null;
  return step(c, (db, number) => markPacked(db, number, c.var.viewer.id, { needPhotos }));
});

const shipment = async (c: C) => ShipmentInput.safeParse(await body(c));
adminOrders.post(`${one}/send`, packers, async (c) => {
  const input = await shipment(c);
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  const answer = await step(c, (db, number) => markSent(db, number, input.data, c.var.viewer.id));
  if (answer.ok) sendNow(c, sentEmailKey(c.req.param('number')));
  return answer;
});
adminOrders.put(`${one}/shipment`, packers, async (c) => {
  const input = await shipment(c);
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return step(c, (db, number) => changeShipment(db, number, input.data));
});
/** The owner sees this on the courier's page, or hears it from the customer. */
adminOrders.post(`${one}/delivered`, staffOnly('owner'), async (c) =>
  step(c, (db, number) => markDelivered(db, number, c.var.viewer.id)),
);

/** What was paid online goes back by itself, so this asks for a fresh sign-in like every refund. */
adminOrders.post(`${one}/came-back`, ownerJustNow(), async (c) => {
  const input = CameBackInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  return withDb(c.env.DB, async (db) => {
    const number = c.req.param('number');
    const order = await findStaffOrder(db, number, 'owner');
    if (!order) return problem(c, 404, 'notFound');
    const result = await markCameBack(db, number, input.data, c.var.viewer.id);
    if (result !== 'done') return problem(c, 409, 'orderChanged');
    sendNow(c, cancelledKey(order.id));
    return c.json({ order: await readFor(c, db) });
  });
});

/** The same is true for an order that the store cannot send. */
adminOrders.post(`${one}/cancel`, ownerJustNow(), async (c) =>
  withDb(c.env.DB, async (db) => {
    const order = await findStaffOrder(db, c.req.param('number'), 'owner');
    if (!order) return problem(c, 404, 'notFound');
    if (!(await cancelOrder(db, order.id, c.var.viewer.id))) return problem(c, 409, 'orderChanged');
    sendNow(c, cancelledKey(order.id));
    return c.json({ order: await readFor(c, db) });
  }),
);

/* Uploading */

const planPhoto = (c: C) => planUpload(c.env, '/api/admin/orders/photos/laptop', { folder: 'packing' });

adminOrders.post('/orders/photos', packers, async (c) => {
  const plan = await planPhoto(c);
  return plan ? c.json(plan) : problem(c, 503, 'photosOff');
});

adminOrders.post('/orders/photos/laptop', packers, (c) => keepOnLaptop(c, 'packing'));
