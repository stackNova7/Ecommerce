import type { Db } from '../db/client.ts';
import { readInvoice } from '../db/queries/invoices.ts';
import {
  findOrder,
  findOrderByNumber,
  readOrder,
  readOrderDetails,
  type Order,
  type OrderLine,
  type Visitor,
} from '../db/queries/orders.ts';
import type { OrderRefund } from '../db/queries/refunds.ts';
import { readReturnable, readReturns, type Return } from '../db/queries/returns.ts';
import { readEvents, readPackingPhotos, readShipment, type Shipment } from '../db/queries/packing.ts';
import type { OrderAddress } from '../db/schema.ts';
import {
  canCancel,
  canSwitchToOnline,
  onlinePrice,
  orderNumber,
  type OrderReason,
  type OrderStatus,
} from '../domain/order.ts';
import type { PhotoKind } from '../domain/packing.ts';
import { pictureUrl } from '../domain/pictures.ts';
import type { Returnable, ReturnStatus } from '../domain/returns.ts';
import { isOrderKey, type OrderLink } from './order-link.ts';
import { checkOrder, paymentWindow, type PaymentWindow } from './payments.ts';
import { razorpayFrom, type RazorpaySettings } from './razorpay.ts';

type PageSettings = RazorpaySettings & { AUTH_SECRET: string; CLOUDINARY_CLOUD?: string };

/** Who asks for an order: a person or a browser, and perhaps the link from an email. */
export type Asker = { visitor: Visitor | null; link: OrderLink | null };
export type Found = {
  order: Order;
  /** Opened with the link from the email, which proves that the email arrives. */
  byLink: boolean;
};

/** Null when there is no such order for whoever asks. */
export async function findFor(
  db: Db,
  settings: PageSettings,
  { visitor, link }: Asker,
  number: string,
): Promise<Found | null> {
  if (!orderNumber.test(number)) return null;
  if (link?.number === number) {
    const order = await findOrderByNumber(db, number);
    if (order && (await isOrderKey(settings.AUTH_SECRET, order, link.key))) return { order, byLink: true };
  }
  const order = visitor && (await findOrder(db, visitor, number));
  return order ? { order, byLink: false } : null;
}

/** A return without the names of staff. */
export type ReturnView = Omit<Return, 'events'> & { reached: Partial<Record<ReturnStatus, number>> };

/** What the shopper sees. */
export type OrderView = {
  number: string;
  status: OrderStatus;
  email: string;
  address: OrderAddress;
  /** In milliseconds, like the other times. */
  placedAt: number;
  payBy: number;
  lines: OrderLine[];
  itemsPaise: number;
  discountPaise: number;
  couponCode: string | null;
  deliveryPaise: number;
  totalPaise: number;
  daysMin: number;
  daysMax: number;
  refund: OrderRefund | null;
  /** There is one from the moment the order is confirmed. */
  hasInvoice: boolean;
  /** When it got to each status for the first time. */
  reached: Partial<Record<OrderStatus, number>>;
  shipment: Shipment | null;
  /** Taken when it was packed. They are shown once the box is closed. */
  photos: { id: string; kind: PhotoKind; url: string }[];
  canCancel: boolean;
  /** Null also when it was cancelled because nobody confirmed it in time. */
  cancelledBy: 'customer' | 'store' | null;
  /** What can still be sent back, and until when. */
  returnable: { by: number; items: Returnable[] } | null;
  returns: ReturnView[];
  /** Set while the payment window can be opened. */
  payment: PaymentWindow | null;
  /** Set for an order that is to be paid in cash. */
  cash: {
    feePaise: number;
    confirmBy: number;
    canConfirm: boolean;
    /** What it costs when it is paid online instead, or null when that is no longer possible. */
    onlinePaise: number | null;
  } | null;
};

export async function viewOrder(
  db: Db,
  settings: PageSettings,
  { order, byLink }: Found,
): Promise<OrderView> {
  const { lines, refund } = await readOrderDetails(db, order.id);
  const razorpay = razorpayFrom(settings);
  const reached: OrderView['reached'] = {};
  const events = await readEvents(db, order.id);
  for (const { status, at } of events) reached[status] ??= at;
  const has = (reason: OrderReason) => events.some((event) => event.reason === reason);
  const photos = reached.packed ? await readPackingPhotos(db, order.id) : [];
  const returns = (await readReturns(db, order.id)).map(({ orderId: _, events, ...one }) => {
    const path = `/api/orders/${order.number}/returns/${one.id}/photos`;
    return {
      ...one,
      photos: one.photos.map((_, index) => `${path}/${index}`),
      reached: Object.fromEntries(events.map(({ status, at }) => [status, at])),
    };
  });
  return {
    number: order.number,
    status: order.status,
    email: order.email,
    address: order.address,
    placedAt: order.createdAt.getTime(),
    payBy: order.payBy.getTime(),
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
    totalPaise: order.totalPaise,
    daysMin: order.daysMin,
    daysMax: order.daysMax,
    refund,
    hasInvoice: (await readInvoice(db, order.id)) !== null,
    reached,
    shipment: await readShipment(db, order.id),
    canCancel: canCancel(order.status),
    cancelledBy: has('cancelled_by_customer') ? 'customer' : has('cancelled_by_store') ? 'store' : null,
    returnable: await readReturnable(db, order),
    returns,
    photos: photos.map(({ id, kind }) => ({ id, kind, url: `/api/orders/${order.number}/photos/${id}` })),
    payment: razorpay && paymentWindow(razorpay, order),
    cash:
      order.method === 'cash'
        ? {
            feePaise: order.cashFeePaise,
            confirmBy: order.confirmBy!.getTime(),
            canConfirm: byLink && order.status === 'awaiting_confirmation',
            onlinePaise: razorpay && canSwitchToOnline(order) ? onlinePrice(order) : null,
          }
        : null,
  };
}

/** Null when there is no such order for whoever asks. */
export async function openOrder(
  db: Db,
  settings: PageSettings,
  asker: Asker,
  number: string,
): Promise<OrderView | null> {
  const found = await findFor(db, settings, asker, number);
  if (!found) return null;
  // Whoever looks at an order that is due sees the truth at once, not after the next timed job.
  if (found.order.checkAt && found.order.checkAt.getTime() <= Date.now()) {
    await checkOrder(db, razorpayFrom(settings), found.order);
    found.order = (await readOrder(db, found.order.id))!;
  }
  return viewOrder(db, settings, found);
}
