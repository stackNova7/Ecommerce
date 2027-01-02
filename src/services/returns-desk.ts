import type { Db } from '../db/client.ts';
import { readOrder } from '../db/queries/orders.ts';
import { readShipment } from '../db/queries/packing.ts';
import { readReturn, type Return } from '../db/queries/returns.ts';
import type { OrderAddress } from '../db/schema.ts';
import type { PayMethod } from '../domain/order.ts';

/** A return as staff see it, with what they need from its order. */
export type StaffReturn = Return & {
  number: string;
  method: PayMethod;
  email: string;
  address: OrderAddress;
  deliveredAt: number | null;
};

export async function viewStaffReturn(db: Db, id: string): Promise<StaffReturn | null> {
  const found = await readReturn(db, id);
  if (!found) return null;
  const { orderId, ...one } = found;
  const order = (await readOrder(db, orderId))!;
  return {
    ...one,
    photos: one.photos.map((_, index) => `/api/admin/returns/${id}/photos/${index}`),
    number: order.number,
    method: order.method,
    email: order.email,
    address: order.address,
    deliveredAt: (await readShipment(db, orderId))?.deliveredAt ?? null,
  };
}
