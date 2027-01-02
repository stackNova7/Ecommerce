import type { StaffRole } from '../auth/viewer.ts';
import type { Db } from '../db/client.ts';
import { findOrderByNumber, readOrderDetails, type Order, type OrderLine } from '../db/queries/orders.ts';
import {
  readEvents,
  readPackingPhotos,
  readShipment,
  recentCouriers,
  type OrderEvent,
  type Shipment,
} from '../db/queries/packing.ts';
import type { OrderRefund } from '../db/queries/refunds.ts';
import { readReturns } from '../db/queries/returns.ts';
import type { OrderAddress } from '../db/schema.ts';
import { orderNumber, toCollect, type OrderStatus, type PayMethod } from '../domain/order.ts';
import { dueAt, mayPackerSee, type PhotoKind } from '../domain/packing.ts';
import { pictureUrl } from '../domain/pictures.ts';
import type { ReturnStatus } from '../domain/returns.ts';

/** Null when there is no such order, or when it is none of a packer's business. */
export async function findStaffOrder(db: Db, number: string, role: StaffRole): Promise<Order | null> {
  const order = orderNumber.test(number) ? await findOrderByNumber(db, number) : null;
  return order && (role !== 'packer' || mayPackerSee(order.status)) ? order : null;
}

/** An order as staff see it. */
export type StaffOrder = {
  number: string;
  status: OrderStatus;
  method: PayMethod;
  /** In milliseconds, like the other times. */
  placedAt: number;
  dueAt: number | null;
  /** Empty for packers, who have no use for it. */
  email: string | null;
  address: OrderAddress;
  lines: OrderLine[];
  itemsPaise: number;
  discountPaise: number;
  couponCode: string | null;
  deliveryPaise: number;
  cashFeePaise: number;
  totalPaise: number;
  /** What the courier asks for at the door. */
  collectPaise: number;
  refund: OrderRefund | null;
  photos: { id: string; kind: PhotoKind; url: string }[];
  shipment: Shipment | null;
  events: OrderEvent[];
  couriers: string[];
  /** For support and the owner, who handle them. */
  returnIds: { id: string; status: ReturnStatus }[];
};

export async function viewStaffOrder(
  db: Db,
  settings: { CLOUDINARY_CLOUD?: string },
  order: Order,
  role: StaffRole,
): Promise<StaffOrder> {
  const { lines, refund } = await readOrderDetails(db, order.id);
  const photos = await readPackingPhotos(db, order.id);
  const events = await readEvents(db, order.id);
  const confirmed = events.find((event) => event.status === 'confirmed');
  return {
    number: order.number,
    status: order.status,
    method: order.method,
    placedAt: order.createdAt.getTime(),
    dueAt: confirmed ? dueAt(confirmed.at, order.daysMax) : null,
    email: role === 'packer' ? null : order.email,
    address: order.address,
    lines: lines.map((line) => ({
      ...line,
      picture: line.picture && {
        ...line.picture,
        source: pictureUrl(line.picture.source, 400, settings.CLOUDINARY_CLOUD),
      },
    })),
    itemsPaise: order.itemsPaise,
    discountPaise: order.discountPaise,
    couponCode: order.couponCode,
    deliveryPaise: order.deliveryPaise,
    cashFeePaise: order.cashFeePaise,
    totalPaise: order.totalPaise,
    collectPaise: toCollect(order),
    refund,
    photos: photos.map(({ id, kind }) => ({
      id,
      kind,
      url: `/api/admin/orders/${order.number}/photos/${id}`,
    })),
    shipment: await readShipment(db, order.id),
    events,
    couriers: await recentCouriers(db),
    returnIds:
      role === 'packer' ? [] : (await readReturns(db, order.id)).map(({ id, status }) => ({ id, status })),
  };
}
