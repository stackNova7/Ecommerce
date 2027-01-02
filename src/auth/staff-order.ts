import type { AstroGlobal } from 'astro';
import { withDb, type Db } from '../db/client.ts';
import type { Order } from '../db/queries/orders.ts';
import { settings } from '../server.ts';
import { findStaffOrder } from '../services/order-desk.ts';
import { openAdmin } from './admin-page.ts';
import type { StaffRole, Viewer } from './viewer.ts';

/** Every admin page about one order starts here. Answers with what it reads, or with another page. */
export async function openStaffOrder<T>(
  astro: AstroGlobal,
  read: (db: Db, order: Order, role: StaffRole) => Promise<T>,
): Promise<{ viewer: Viewer; order: Order; data: T } | Response> {
  const viewer = await openAdmin(astro, 'owner', 'packer', 'support');
  if (viewer instanceof Response) return viewer;
  const found = await withDb(settings.DB, async (db) => {
    const order = await findStaffOrder(db, astro.params.number!, viewer.role!);
    return order && { viewer, order, data: await read(db, order, viewer.role!) };
  });
  return found ?? astro.rewrite('/404');
}
