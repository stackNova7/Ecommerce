import type { Db } from '../db/client.ts';
import { readInvoice } from '../db/queries/invoices.ts';
import {
  findOrder,
  findOrderByNumber,
  readOrder,
  readOrderDetails,
  type Order,
  type OrderLine,
  type OrderRefund,
  type Visitor,
} from '../db/queries/orders.ts';
import { readEvents, readPackingPhotos, readShipment, type Shipment } from '../db/queries/packing.ts';
import type { OrderAddress } from '../db/schema.ts';
import { canSwitchToOnline, onlinePrice, orderNumber, type OrderStatus } from '../domain/order.ts';
import type { PhotoKind } from '../domain/packing.ts';
import { pictureUrl } from '../domain/pictures.ts';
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
  for (const { status, at } of await readEvents(db, order.id)) reached[status] ??= at;
  const photos = reached.packed ? await readPackingPhotos(db, order.id) : [];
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
