import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { complaintStatuses, complaintTopics } from '../domain/complaint.ts';
import { logKinds, type Change } from '../domain/log.ts';
import type { CreditNoteContent, InvoiceContent } from '../domain/invoice.ts';
import { orderReasons, orderStatuses, payMethods, refundReasons } from '../domain/order.ts';
import { photoKinds } from '../domain/packing.ts';
import { hideReasons } from '../domain/review.ts';
import { conditions, refundMethods, returnReasons, returnStatuses } from '../domain/returns.ts';

// Money is always a whole number of paise.

const id = () => uuid('id').primaryKey().defaultRandom();
const time = (name: string) => timestamp(name, { withTimezone: true });
const stamps = {
  createdAt: time('created_at').notNull().defaultNow(),
  updatedAt: time('updated_at')
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/* Catalogue */

export const productStatus = pgEnum('product_status', ['draft', 'live', 'archived']);

export const sellers = pgTable('sellers', {
  id: id(),
  name: text('name').notNull(),
  legalName: text('legal_name'),
  address: text('address'),
  state: text('state'),
  /** Empty until GST registration. While empty, the store may not mention GST. */
  gstin: text('gstin'),
  ...stamps,
});

export const categories = pgTable('categories', {
  id: id(),
  parentId: uuid('parent_id'),
  slug: text('slug').notNull().unique(),
  nameEn: text('name_en').notNull(),
  nameHi: text('name_hi'),
  position: integer('position').notNull().default(0),
  ...stamps,
});

export const categoryAttributes = pgTable(
  'category_attributes',
  {
    id: id(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'cascade' }),
    /** The name used in products.attributes and in shop addresses. Never changes. */
    key: text('key').notNull(),
    labelEn: text('label_en').notNull(),
    labelHi: text('label_hi'),
    type: text('type', { enum: ['text', 'number', 'choice', 'yes_no'] }).notNull(),
    unit: text('unit'),
    choices: jsonb('choices').$type<string[]>(),
    isFilter: boolean('is_filter').notNull().default(false),
    position: integer('position').notNull().default(0),
    ...stamps,
  },
  (t) => [uniqueIndex('category_attributes_key').on(t.categoryId, t.key)],
);

export const products = pgTable(
  'products',
  {
    id: id(),
    sellerId: uuid('seller_id')
      .notNull()
      .references(() => sellers.id),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id),
    slug: text('slug').notNull().unique(),
    nameEn: text('name_en').notNull(),
    nameHi: text('name_hi'),
    descriptionEn: text('description_en').notNull().default(''),
    descriptionHi: text('description_hi'),
    attributes: jsonb('attributes').$type<Record<string, string | number | boolean>>(),
    countryOfOrigin: text('country_of_origin').notNull(),
    hsnCode: text('hsn_code'),
    gstRatePercent: smallint('gst_rate_percent'),
    isReturnable: boolean('is_returnable').notNull().default(true),
    status: productStatus('status').notNull().default('draft'),
    /** Names, options and details in one line for search. Kept up to date by the database. */
    searchText: text('search_text').notNull().default(''),
    ...stamps,
  },
  (t) => [index('products_category').on(t.categoryId), index('products_status').on(t.status)],
);

export const variants = pgTable(
  'variants',
  {
    id: id(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull().unique(),
    /** For example { "colour": "Blue" }. Empty when the product has one version. */
    options: jsonb('options').$type<Record<string, string>>().notNull().default({}),
    /** Colour for the round picker, when the option is a colour. */
    swatch: text('swatch'),
    pricePaise: integer('price_paise').notNull(),
    mrpPaise: integer('mrp_paise'),
    weightGrams: integer('weight_grams'),
    position: integer('position').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    ...stamps,
  },
  (t) => [
    index('variants_product').on(t.productId),
    check('variants_price_positive', sql`${t.pricePaise} > 0`),
    check('variants_mrp_not_below_price', sql`${t.mrpPaise} is null or ${t.mrpPaise} >= ${t.pricePaise}`),
  ],
);

export const images = pgTable(
  'images',
  {
    id: id(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    /** Set when the picture shows one version only, such as one colour. */
    variantId: uuid('variant_id').references(() => variants.id, { onDelete: 'cascade' }),
    /** A Cloudinary id, or a path that starts with "/" for a file in this project. */
    source: text('source').notNull(),
    altEn: text('alt_en').notNull(),
    altHi: text('alt_hi'),
    position: integer('position').notNull().default(0),
    ...stamps,
  },
  (t) => [index('images_product').on(t.productId)],
);

/** Written by a database trigger whenever a price changes, never by the store itself. */
export const priceHistory = pgTable(
  'price_history',
  {
    id: id(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id, { onDelete: 'cascade' }),
    pricePaise: integer('price_paise').notNull(),
    startsAt: time('starts_at').notNull().defaultNow(),
    endsAt: time('ends_at'),
  },
  (t) => [
    index('price_history_variant').on(t.variantId, t.startsAt),
    uniqueIndex('price_history_one_open')
      .on(t.variantId)
      .where(sql`${t.endsAt} is null`),
  ],
);

/* Stock */

export const stock = pgTable(
  'stock',
  {
    variantId: uuid('variant_id')
      .primaryKey()
      .references(() => variants.id, { onDelete: 'cascade' }),
    onHand: integer('on_hand').notNull().default(0),
    reserved: integer('reserved').notNull().default(0),
    lowAt: integer('low_at').notNull().default(5),
    ...stamps,
  },
  (t) => [
    check('stock_reserved_not_negative', sql`${t.reserved} >= 0`),
    check('stock_covers_reserved', sql`${t.onHand} >= ${t.reserved}`),
  ],
);

export const stockMovements = pgTable(
  'stock_movements',
  {
    id: id(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id),
    change: integer('change').notNull(),
    reason: text('reason', {
      enum: ['received', 'sold', 'returned', 'came_back', 'damaged', 'corrected'],
    }).notNull(),
    orderId: uuid('order_id'),
    userId: uuid('user_id'),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('stock_movements_variant').on(t.variantId, t.createdAt)],
);

/** People who asked for one email when a sold-out version is back. */
export const stockAlerts = pgTable(
  'stock_alerts',
  {
    id: id(),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
    /** Set just before the email goes out, so nobody gets two. */
    sentAt: time('sent_at'),
    tries: smallint('tries').notNull().default(0),
  },
  (t) => [
    uniqueIndex('stock_alerts_one_waiting')
      .on(t.variantId, t.email)
      .where(sql`${t.sentAt} is null`),
  ],
);

/* Delivery */

export const deliveryZones = pgTable('delivery_zones', {
  id: id(),
  name: text('name').notNull(),
  chargePaise: integer('charge_paise').notNull(),
  daysMin: smallint('days_min').notNull(),
  daysMax: smallint('days_max').notNull(),
  cashAllowed: boolean('cash_allowed').notNull().default(true),
  isActive: boolean('is_active').notNull().default(true),
  ...stamps,
});

/** The longest matching beginning of a pincode decides the zone. */
export const deliveryPrefixes = pgTable(
  'delivery_prefixes',
  {
    prefix: text('prefix').primaryKey(),
    zoneId: uuid('zone_id')
      .notNull()
      .references(() => deliveryZones.id, { onDelete: 'cascade' }),
  },
  (t) => [check('delivery_prefixes_digits', sql`${t.prefix} ~ '^[1-9][0-9]{0,5}$'`)],
);

/* People. The first four tables follow the login library, Better Auth. */

export const users = pgTable('users', {
  id: id(),
  name: text('name').notNull().default(''),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  ...stamps,
});

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    token: text('token').notNull().unique(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: time('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    ...stamps,
  },
  (t) => [index('sessions_user').on(t.userId)],
);

export const accounts = pgTable(
  'accounts',
  {
    id: id(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: time('access_token_expires_at'),
    refreshTokenExpiresAt: time('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    ...stamps,
  },
  (t) => [index('accounts_user').on(t.userId)],
);

export const verifications = pgTable(
  'verifications',
  {
    id: id(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: time('expires_at').notNull(),
    ...stamps,
  },
  (t) => [index('verifications_identifier').on(t.identifier)],
);

export const staffRoles = pgTable(
  'staff_roles',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'packer', 'support'] }).notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId] })],
);

export const wishlistItems = pgTable(
  'wishlist_items',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] })],
);

export const addresses = pgTable(
  'addresses',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Ten digits, without 91 in front. */
    phone: text('phone').notNull(),
    line1: text('line1').notNull(),
    line2: text('line2'),
    city: text('city').notNull(),
    state: text('state').notNull(),
    pincode: text('pincode').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    ...stamps,
  },
  (t) => [
    index('addresses_user').on(t.userId),
    uniqueIndex('addresses_one_default')
      .on(t.userId)
      .where(sql`${t.isDefault}`),
  ],
);

/* Buying */

export const coupons = pgTable(
  'coupons',
  {
    id: id(),
    code: text('code').notNull().unique(),
    kind: text('kind', { enum: ['percent', 'amount'] }).notNull(),
    /** A whole percentage, or paise. */
    value: integer('value').notNull(),
    minimumPaise: integer('minimum_paise').notNull().default(0),
    /** The most a percentage may take off. */
    capPaise: integer('cap_paise'),
    startsAt: time('starts_at').notNull(),
    endsAt: time('ends_at'),
    maxUses: integer('max_uses'),
    maxPerPerson: integer('max_per_person'),
    isActive: boolean('is_active').notNull().default(true),
    ...stamps,
  },
  (t) => [
    check('coupons_code', sql`${t.code} ~ '^[A-Z0-9]{4,20}$'`),
    check('coupons_value', sql`${t.value} > 0 and (${t.kind} <> 'percent' or ${t.value} <= 100)`),
  ],
);

/** One row for each order that used a coupon. It goes when the order expires unpaid. */
export const couponUses = pgTable(
  'coupon_uses',
  {
    orderId: uuid('order_id')
      .primaryKey()
      .references(() => orders.id, { onDelete: 'cascade' }),
    couponId: uuid('coupon_id')
      .notNull()
      .references(() => coupons.id),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** In small letters. Guests have no account, so the limit for one person also looks at this. */
    email: text('email').notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('coupon_uses_coupon').on(t.couponId, t.userId), index('coupon_uses_email').on(t.email)],
);

/** One cart for each signed-in person, and one for each browser where nobody is signed in. */
export const carts = pgTable(
  'carts',
  {
    id: id(),
    userId: uuid('user_id')
      .unique()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** The browser holds the token itself. Only its hash is kept, so a leaked table opens no cart. */
    tokenHash: text('token_hash').unique(),
    pincode: text('pincode'),
    couponId: uuid('coupon_id').references(() => coupons.id, { onDelete: 'set null' }),
    ...stamps,
  },
  (t) => [
    index('carts_updated').on(t.updatedAt),
    check('carts_one_holder', sql`(${t.userId} is null) <> (${t.tokenHash} is null)`),
  ],
);

export const cartItems = pgTable(
  'cart_items',
  {
    cartId: uuid('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id, { onDelete: 'cascade' }),
    quantity: smallint('quantity').notNull(),
    /** The price when it was added, so the cart can say that it has changed. */
    pricePaise: integer('price_paise').notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.cartId, t.variantId] }),
    check('cart_items_quantity', sql`${t.quantity} between 1 and 10`),
  ],
);

/* Orders and payments */

/** What an order says about where it goes. Kept as it was, whatever happens to the saved address. */
export type OrderAddress = {
  name: string;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  pincode: string;
};

export const orders = pgTable(
  'orders',
  {
    id: id(),
    seq: integer('seq').notNull().generatedAlwaysAsIdentity(),
    /**
     * What people read out on the phone. Every seq gives another number, because 61803399 shares no
     * factor with 100000000, and the number does not show how many orders the store has had.
     */
    number: text('number')
      .notNull()
      .unique()
      .generatedAlwaysAs(sql`'ZN' || lpad(((seq::bigint * 61803399 + 14142135) % 100000000)::text, 8, '0')`),
    /** Made by the browser for one press of the button, so pressing twice gives one order. */
    requestKey: text('request_key').notNull().unique(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** For a guest: the hash of the token in the browser that placed it. */
    tokenHash: text('token_hash'),
    /** In small letters. */
    email: text('email').notNull(),
    address: jsonb('address').$type<OrderAddress>().notNull(),
    status: text('status', { enum: orderStatuses }).notNull(),
    method: text('method', { enum: payMethods }).notNull().default('online'),
    itemsPaise: integer('items_paise').notNull(),
    discountPaise: integer('discount_paise').notNull(),
    deliveryPaise: integer('delivery_paise').notNull(),
    /** The charge for collecting cash. It goes when the order is paid online after all. */
    cashFeePaise: integer('cash_fee_paise').notNull().default(0),
    totalPaise: integer('total_paise').notNull(),
    couponCode: text('coupon_code'),
    daysMin: smallint('days_min').notNull(),
    daysMax: smallint('days_max').notNull(),
    razorpayOrderId: text('razorpay_order_id').unique(),
    /**
     * Until then it can be paid online. The pieces of an online order are kept that long. For a
     * cash order it moves each time the shopper opens the payment window.
     */
    payBy: time('pay_by').notNull(),
    /** Cash only: until then the pieces are kept for an order that is not confirmed. */
    confirmBy: time('confirm_by'),
    /** Cash only: when to send the one reminder. Empty once it is sent. */
    remindAt: time('remind_at'),
    /** When the timed job looks at it next. Empty when there is nothing left to wait for. */
    checkAt: time('check_at'),
    ...stamps,
  },
  (t) => [
    index('orders_user').on(t.userId),
    index('orders_token').on(t.tokenHash),
    index('orders_email').on(t.email),
    index('orders_status').on(t.status, t.createdAt),
    index('orders_due')
      .on(t.checkAt)
      .where(sql`${t.checkAt} is not null`),
    check(
      'orders_total',
      sql`${t.totalPaise} = ${t.itemsPaise} - ${t.discountPaise} + ${t.deliveryPaise} + ${t.cashFeePaise}
        and ${t.totalPaise} >= 0`,
    ),
    check(
      'orders_cash',
      sql`case when ${t.method} = 'cash' then ${t.confirmBy} is not null and ${t.cashFeePaise} >= 0
        else ${t.cashFeePaise} = 0 and ${t.status} <> 'awaiting_confirmation' end`,
    ),
  ],
);

/** Names and prices as they were. Pieces stay reserved in stock until the order leaves or expires. */
export const orderItems = pgTable(
  'order_items',
  {
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id),
    name: text('name').notNull(),
    options: jsonb('options').$type<Record<string, string>>().notNull(),
    pricePaise: integer('price_paise').notNull(),
    quantity: smallint('quantity').notNull(),
    /** Its share of the coupon, for the whole line. A return gives back the rest. */
    discountPaise: integer('discount_paise').notNull(),
    hsnCode: text('hsn_code'),
    gstRatePercent: smallint('gst_rate_percent'),
    /** As the product page said on the day. */
    isReturnable: boolean('is_returnable').notNull().default(true),
    position: smallint('position').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.variantId] }),
    index('order_items_variant').on(t.variantId),
    check('order_items_quantity', sql`${t.quantity} > 0`),
    check('order_items_discount', sql`${t.discountPaise} between 0 and ${t.pricePaise} * ${t.quantity}::int`),
  ],
);

/** Everything that happened to an order, written in the same step as the change itself. */
export const orderEvents = pgTable(
  'order_events',
  {
    id: id(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    /** The new status. */
    status: text('status', { enum: orderStatuses }).notNull(),
    reason: text('reason', { enum: orderReasons }).notNull(),
    /** Empty when the store did it by itself. */
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('order_events_order').on(t.orderId, t.createdAt)],
);

/** One parcel for each order. */
export const shipments = pgTable(
  'shipments',
  {
    orderId: uuid('order_id')
      .primaryKey()
      .references(() => orders.id, { onDelete: 'cascade' }),
    courier: text('courier').notNull(),
    /** Empty when the store delivers it itself. */
    trackingNumber: text('tracking_number'),
    /** The courier's page about this parcel. */
    trackingUrl: text('tracking_url'),
    sentAt: time('sent_at').notNull().defaultNow(),
    deliveredAt: time('delivered_at'),
  },
  (t) => [index('shipments_sent').on(t.sentAt)],
);

/** Taken on the packing table. Only staff and the customer of the order can see them. */
export const packingPhotos = pgTable(
  'packing_photos',
  {
    id: id(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: photoKinds }).notNull(),
    /** Its name where photos are kept. */
    source: text('source').notNull().unique(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('packing_photos_order').on(t.orderId)],
);

/** One row for each try to pay that Razorpay told us about. */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    razorpayId: text('razorpay_id').notNull().unique(),
    amountPaise: integer('amount_paise').notNull(),
    /** A failed try can still succeed later. A paid one never goes back. */
    status: text('status', { enum: ['failed', 'paid'] }).notNull(),
    method: text('method'),
    error: text('error'),
    ...stamps,
  },
  (t) => [index('payments_order').on(t.orderId)],
);

/** Notifications from Razorpay. The unique id stops one that arrives twice. */
export const paymentEvents = pgTable('payment_events', {
  /** Razorpay's own id for the event. */
  id: text('id').primaryKey(),
  type: text('type').notNull(),
  /** Only what the store needs. Card, phone and email details are left out. */
  content: jsonb('content').notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
  processedAt: time('processed_at'),
});

/* Returns and refunds */

export const returns = pgTable(
  'returns',
  {
    id: id(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    reason: text('reason', { enum: returnReasons }).notNull(),
    /** In the customer's words. */
    note: text('note'),
    /** The names of the customer's photos, where photos are kept. */
    photos: jsonb('photos').$type<string[]>().notNull().default([]),
    status: text('status', { enum: returnStatuses }).notNull().default('requested'),
    /** What staff last told the customer about it. */
    answer: text('answer'),
    /** Who collects it, when the store sends someone. */
    courier: text('courier'),
    trackingNumber: text('tracking_number'),
    /** Delivery and the charge for cash, paid back because the store was at fault. */
    extrasPaise: integer('extras_paise').notNull().default(0),
    ...stamps,
  },
  (t) => [index('returns_order').on(t.orderId), index('returns_status').on(t.status, t.createdAt)],
);

export const returnItems = pgTable(
  'return_items',
  {
    returnId: uuid('return_id')
      .notNull()
      .references(() => returns.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id),
    quantity: smallint('quantity').notNull(),
    /** Empty until someone has looked at it. */
    condition: text('condition', { enum: conditions }),
    refundPaise: integer('refund_paise').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.returnId, t.variantId] }),
    check('return_items_quantity', sql`${t.quantity} > 0`),
  ],
);

/** Every move of a return, like order_events for an order. */
export const returnEvents = pgTable(
  'return_events',
  {
    id: id(),
    returnId: uuid('return_id')
      .notNull()
      .references(() => returns.id, { onDelete: 'cascade' }),
    status: text('status', { enum: returnStatuses }).notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('return_events_return').on(t.returnId)],
);

/**
 * Money on its way back. What is paid back for one payment is never more than the payment, which
 * `giveBack` makes sure of.
 */
export const refunds = pgTable(
  'refunds',
  {
    id: id(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    /** Empty for an order that was paid in cash, because there is nothing at Razorpay to send back. */
    paymentId: uuid('payment_id').references(() => payments.id),
    returnId: uuid('return_id')
      .unique()
      .references(() => returns.id),
    method: text('method', { enum: refundMethods }).notNull().default('online'),
    amountPaise: integer('amount_paise').notNull(),
    reason: text('reason', { enum: refundReasons }).notNull(),
    status: text('status', { enum: ['waiting', 'sent'] })
      .notNull()
      .default('waiting'),
    /** By when it has to be sent. It only moves while a UPI ID is missing, never when something fails. */
    dueAt: time('due_at').notNull(),
    razorpayId: text('razorpay_id').unique(),
    sentAt: time('sent_at'),
    /** When Razorpay said that the bank has it, and the bank's number for it. */
    arrivedAt: time('arrived_at'),
    bankReference: text('bank_reference'),
    /** Goes up when Razorpay could not pay it, so that the next try counts as a new refund. */
    attempt: smallint('attempt').notNull().default(0),
    problem: text('problem'),
    /** The customer's UPI ID, unreadable here. Deleted some time after the money is sent. */
    upi: text('upi'),
    /** When Razorpay was last asked about it, and when someone was told that time is running out. */
    askedAt: time('asked_at'),
    warnedAt: time('warned_at'),
    ...stamps,
  },
  (t) => [
    index('refunds_order').on(t.orderId),
    index('refunds_payment').on(t.paymentId),
    index('refunds_open')
      .on(t.dueAt)
      .where(sql`${t.status} = 'waiting' or ${t.arrivedAt} is null`),
    // One payment in the owner's app cannot settle two refunds.
    uniqueIndex('refunds_upi_reference')
      .on(t.bankReference)
      .where(sql`${t.method} = 'upi'`),
    check('refunds_amount', sql`${t.amountPaise} > 0`),
    check('refunds_way', sql`(${t.method} = 'online') = (${t.paymentId} is not null)`),
  ],
);

/** What was printed for an order, and never changed afterwards. */
export const invoices = pgTable(
  'invoices',
  {
    id: id(),
    number: text('number').notNull().unique(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    content: jsonb('content').$type<InvoiceContent>().notNull(),
    issuedAt: time('issued_at').notNull(),
    /** Set when another invoice took its place. It is kept, because its number is used. */
    cancelledAt: time('cancelled_at'),
  },
  (t) => [
    uniqueIndex('invoices_order')
      .on(t.orderId)
      .where(sql`${t.cancelledAt} is null`),
  ],
);

/** What an invoice no longer covers, because something came back. Like invoices, they never change. */
export const creditNotes = pgTable(
  'credit_notes',
  {
    id: id(),
    number: text('number').notNull().unique(),
    invoiceId: uuid('invoice_id')
      .notNull()
      .references(() => invoices.id),
    returnId: uuid('return_id')
      .notNull()
      .unique()
      .references(() => returns.id),
    content: jsonb('content').$type<CreditNoteContent>().notNull(),
    issuedAt: time('issued_at').notNull(),
  },
  (t) => [index('credit_notes_invoice').on(t.invoiceId)],
);

/** Numbers that must follow each other without gaps, such as those of invoices. */
export const counters = pgTable('counters', {
  name: text('name').primaryKey(),
  /** The last one that was given out. */
  value: integer('value').notNull(),
});

/* Reviews */

/** Only from people who bought it here. */
export const reviews = pgTable(
  'reviews',
  {
    id: id(),
    productId: uuid('product_id')
      .notNull()
      .references(() => products.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => variants.id),
    /** The order that shows that they bought it. */
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    /** Of that order, and never shown. One person has one review of a product. */
    email: text('email').notNull(),
    /** What the buyer wants to be called. */
    name: text('name').notNull(),
    rating: smallint('rating').notNull(),
    text: text('text'),
    writtenAt: time('written_at').notNull().defaultNow(),
    /** What the store says to it, for everyone to read. */
    reply: text('reply'),
    hiddenAt: time('hidden_at'),
    hiddenReason: text('hidden_reason', { enum: hideReasons }),
    ...stamps,
  },
  (t) => [
    uniqueIndex('reviews_once').on(t.productId, t.email),
    index('reviews_product').on(t.productId, t.writtenAt),
    index('reviews_written').on(t.writtenAt),
    check('reviews_rating', sql`${t.rating} between 1 and 5`),
    check('reviews_hidden', sql`(${t.hiddenAt} is null) = (${t.hiddenReason} is null)`),
  ],
);

/* Complaints */

export const complaints = pgTable(
  'complaints',
  {
    id: id(),
    seq: integer('seq').notNull().generatedAlwaysAsIdentity(),
    /** Made like the number of an order. */
    number: text('number')
      .notNull()
      .unique()
      .generatedAlwaysAs(sql`'C' || lpad(((seq::bigint * 61803399 + 27182818) % 100000000)::text, 8, '0')`),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    /** The one they signed in with, so it is theirs. */
    email: text('email').notNull(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'set null' }),
    topic: text('topic', { enum: complaintTopics }).notNull(),
    status: text('status', { enum: complaintStatuses }).notNull().default('open'),
    acknowledgeBy: time('acknowledge_by').notNull(),
    /** When somebody from the store first answered. */
    acknowledgedAt: time('acknowledged_at'),
    resolveBy: time('resolve_by').notNull(),
    solvedAt: time('solved_at'),
    /** When someone was last told that time is running out. */
    warnedAt: time('warned_at'),
    ...stamps,
  },
  (t) => [
    index('complaints_user').on(t.userId),
    index('complaints_email').on(t.email),
    index('complaints_order').on(t.orderId),
    index('complaints_status').on(t.status, t.resolveBy),
    check('complaints_solved', sql`(${t.status} = 'solved') = (${t.solvedAt} is not null)`),
  ],
);

/** What was written, by either side. Nothing is changed afterwards. */
export const complaintMessages = pgTable(
  'complaint_messages',
  {
    id: id(),
    complaintId: uuid('complaint_id')
      .notNull()
      .references(() => complaints.id, { onDelete: 'cascade' }),
    text: text('text').notNull(),
    isStaff: boolean('is_staff').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('complaint_messages_complaint').on(t.complaintId, t.createdAt)],
);

/* Running the store */

/**
 * Work that must not be lost, saved in the same step as the change that caused it. Finished work
 * is deleted. After the last try it stays here with its error, for the owner to see.
 */
export const jobs = pgTable(
  'jobs',
  {
    id: id(),
    type: text('type').notNull(),
    content: jsonb('content').notNull(),
    /** The same work is never added twice while it waits. */
    key: text('key').notNull().unique(),
    runAt: time('run_at').notNull().defaultNow(),
    attempts: smallint('attempts').notNull().default(0),
    lastError: text('last_error'),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('jobs_run_at').on(t.runAt)],
);

/** Who changed what in the store. Orders, returns and refunds keep their own story. */
export const auditLog = pgTable(
  'audit_log',
  {
    id: id(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: logKinds }).notNull(),
    action: text('action', { enum: ['added', 'changed', 'removed'] }).notNull(),
    /** What it was called then. */
    name: text('name').notNull(),
    changes: jsonb('changes').$type<Change[]>().notNull(),
    createdAt: time('created_at').notNull().defaultNow(),
  },
  (t) => [index('audit_log_time').on(t.createdAt)],
);

export const rateLimits = pgTable('rate_limits', {
  key: text('key').primaryKey(),
  count: integer('count').notNull(),
  windowStart: time('window_start').notNull(),
});

export const settings = pgTable('settings', {
  name: text('name').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: stamps.updatedAt,
});

/** Laptop only: emails are kept here and shown on screen, never sent. */
export const devEmails = pgTable('dev_emails', {
  id: id(),
  recipient: text('recipient').notNull(),
  subject: text('subject').notNull(),
  body: text('body').notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
});

const bytes = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });

/** Laptop only: photos are kept here. Online they go to Cloudinary. */
export const devPhotos = pgTable('dev_photos', {
  id: id(),
  type: text('type').notNull(),
  content: bytes('content').notNull(),
  /** A packing photo, which its address alone does not open. */
  isPrivate: boolean('is_private').notNull().default(false),
  createdAt: time('created_at').notNull().defaultNow(),
});

/** Laptop only: what the stand-in for Razorpay remembers. Online the real one is used. */
export const devRazorpay = pgTable('dev_razorpay', {
  /** Looks like Razorpay's own: order_…, pay_… or rfnd_…. */
  id: text('id').primaryKey(),
  /** The order of a payment, or the payment of a refund. */
  parent: text('parent'),
  content: jsonb('content').$type<Record<string, unknown>>().notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
});
