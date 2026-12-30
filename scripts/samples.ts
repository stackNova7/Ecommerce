import { eq } from 'drizzle-orm';
import type { connect } from './database.ts';
import {
  categories,
  categoryAttributes,
  deliveryPrefixes,
  deliveryZones,
  images,
  priceHistory,
  products,
  sellers,
  stock,
  stockMovements,
  variants,
} from '../src/db/schema.ts';

type Db = Awaited<ReturnType<typeof connect>>['db'];

const departments = [
  ['lighting', 'Lighting', 'रोशनी'],
  ['audio', 'Audio', 'ऑडियो'],
  ['kitchen', 'Kitchen', 'रसोई'],
  ['table', 'Table', 'टेबल'],
  ['stationery', 'Stationery', 'स्टेशनरी'],
  ['travel', 'Travel', 'यात्रा'],
] as const;

type SampleDetail = Pick<
  typeof categoryAttributes.$inferInsert,
  'key' | 'labelEn' | 'type' | 'unit' | 'choices'
>;
const details: Partial<Record<(typeof departments)[number][0], SampleDetail[]>> = {
  lighting: [
    { key: 'height', labelEn: 'Height', type: 'number', unit: 'cm' },
    { key: 'dimmer', labelEn: 'Dimmer', type: 'yes_no' },
  ],
  audio: [{ key: 'battery', labelEn: 'Battery life', type: 'number', unit: 'hours' }],
  kitchen: [{ key: 'power', labelEn: 'Power', type: 'choice', choices: ['Electric', 'Gas', 'None'] }],
  travel: [
    { key: 'capacity', labelEn: 'Capacity', type: 'number', unit: 'ml' },
    { key: 'material', labelEn: 'Material', type: 'choice', choices: ['Steel', 'Glass', 'Plastic'] },
  ],
};

type SampleVersion = {
  sku: string;
  colour: string;
  swatch: string;
  price: number;
  mrp?: number;
  /** Earlier prices: how many days ago each one started. */
  before?: [daysAgo: number, price: number][];
  onHand: number;
  picture: string;
  alt: string;
};
type Sample = {
  slug: string;
  department: (typeof departments)[number][0];
  name: string;
  description: string;
  attributes?: Record<string, string | number | boolean>;
  versions: SampleVersion[];
  extra?: { picture: string; alt: string }[];
};

// Invented products for building and testing. Their pictures are 3D drawings.
const samples: Sample[] = [
  {
    slug: 'steel-bottle-1-litre',
    department: 'travel',
    name: 'Steel bottle, 1 litre',
    description: 'Double-wall steel with a powder-coated finish and a carry loop. 27 cm tall, 7.5 cm wide.',
    attributes: { capacity: 1000, material: 'Steel' },
    versions: [
      {
        sku: 'BTL-1L-BLU',
        colour: 'Blue',
        swatch: '#4d6680',
        price: 1299,
        mrp: 1499,
        before: [
          [140, 1499],
          [62, 1249],
          [48, 1399],
          [19, 1199],
          [12, 1299],
        ],
        onHand: 24,
        picture: 'bottle-blue',
        alt: 'Blue steel bottle',
      },
      {
        sku: 'BTL-1L-SND',
        colour: 'Sand',
        swatch: '#c7b694',
        price: 1299,
        mrp: 1499,
        onHand: 3,
        picture: 'bottle-sand',
        alt: 'Sand steel bottle',
      },
      {
        sku: 'BTL-1L-MOS',
        colour: 'Moss',
        swatch: '#6d7a4d',
        price: 1399,
        onHand: 0,
        picture: 'bottle-moss',
        alt: 'Moss green steel bottle',
      },
    ],
    extra: [
      { picture: 'bottle-cap', alt: 'Close view of the steel loop and cap' },
      { picture: 'bottle-use', alt: 'The bottle beside a mug, to show its size' },
    ],
  },
  {
    slug: 'table-lamp',
    department: 'lighting',
    name: 'Table lamp',
    description: 'A steel dome shade on a slim stem, with a dimmer on the cable. 46 cm tall.',
    attributes: { height: 46, dimmer: true },
    versions: [
      {
        sku: 'LMP-TBL-BRK',
        colour: 'Brick',
        swatch: '#8f3f27',
        price: 4499,
        before: [
          [75, 4999],
          [40, 4499],
        ],
        onHand: 12,
        picture: 'lamp',
        alt: 'Brick red table lamp, switched on',
      },
    ],
  },
  {
    slug: 'electric-kettle-1-litre',
    department: 'kitchen',
    name: 'Electric kettle, 1 litre',
    description: 'A narrow spout for slow pouring. Switches off when the water boils.',
    attributes: { power: 'Electric' },
    versions: [
      {
        sku: 'KTL-1L-GRN',
        colour: 'Green',
        swatch: '#2f5a42',
        price: 3299,
        onHand: 9,
        picture: 'kettle',
        alt: 'Green electric kettle with a curved spout',
      },
    ],
  },
  {
    slug: 'portable-speaker',
    department: 'audio',
    name: 'Portable speaker',
    description: 'Woven fabric over a steel frame, with a carry strap. Plays for 14 hours on one charge.',
    attributes: { battery: 14 },
    versions: [
      {
        sku: 'SPK-PRT-RED',
        colour: 'Dark red',
        swatch: '#6d2b2e',
        price: 5999,
        onHand: 7,
        picture: 'speaker',
        alt: 'Dark red portable speaker with a strap',
      },
    ],
  },
  {
    slug: 'stoneware-mugs-pair',
    department: 'table',
    name: 'Stoneware mugs, pair',
    description: 'Two speckled mugs with an unglazed base. 320 ml each, safe in a dishwasher.',
    versions: [
      {
        sku: 'MUG-STN-2',
        colour: 'Cream and tan',
        swatch: '#b59a78',
        price: 1599,
        onHand: 18,
        picture: 'mugs',
        alt: 'Two stoneware mugs, one cream and one tan',
      },
    ],
  },
  {
    slug: 'notebooks-set-of-3',
    department: 'stationery',
    name: 'Notebooks, set of 3',
    description: 'Cloth covers and 160 dotted pages each, with an elastic band. A5 size.',
    versions: [
      {
        sku: 'NTB-A5-3',
        colour: 'Ochre',
        swatch: '#8d7a3c',
        price: 899,
        onHand: 40,
        picture: 'notebooks',
        alt: 'Three cloth notebooks with a pencil on top',
      },
    ],
  },
];

/** Adds the sample shop to an empty database. Does nothing if products are already there. */
export async function addSamples(db: Db) {
  const existing = await db.select({ id: products.id }).from(products).limit(1);
  if (existing.length) return false;

  await db.transaction(async (tx) => {
    const [seller] = await tx.insert(sellers).values({ name: 'ZUNO', state: 'Karnataka' }).returning();
    const categoryIds = new Map<string, string>();
    for (const [position, [slug, nameEn, nameHi]] of departments.entries()) {
      const [row] = await tx.insert(categories).values({ slug, nameEn, nameHi, position }).returning();
      categoryIds.set(slug, row!.id);
      const own = details[slug];
      if (own) {
        await tx
          .insert(categoryAttributes)
          .values(
            own.map((detail, place) => ({ ...detail, categoryId: row!.id, isFilter: true, position: place })),
          );
      }
    }

    for (const sample of samples) {
      const [product] = await tx
        .insert(products)
        .values({
          sellerId: seller!.id,
          categoryId: categoryIds.get(sample.department)!,
          slug: sample.slug,
          nameEn: sample.name,
          descriptionEn: sample.description,
          attributes: sample.attributes ?? null,
          countryOfOrigin: 'India',
          status: 'live',
        })
        .returning();
      for (const [position, version] of sample.versions.entries()) {
        const [variant] = await tx
          .insert(variants)
          .values({
            productId: product!.id,
            sku: version.sku,
            options: { colour: version.colour },
            swatch: version.swatch,
            pricePaise: version.price * 100,
            mrpPaise: version.mrp ? version.mrp * 100 : null,
            position,
          })
          .returning();
        if (version.before) {
          // The trigger has just opened today's price. Older ones are added around it.
          await tx.delete(priceHistory).where(eq(priceHistory.variantId, variant!.id));
          const day = (ago: number) => new Date(Date.now() - ago * 86_400_000);
          await tx.insert(priceHistory).values(
            version.before.map(([ago, price], index) => ({
              variantId: variant!.id,
              pricePaise: price * 100,
              startsAt: day(ago),
              endsAt: version.before![index + 1] ? day(version.before![index + 1]![0]) : null,
            })),
          );
        }
        await tx.insert(stock).values({ variantId: variant!.id, onHand: version.onHand });
        if (version.onHand) {
          await tx
            .insert(stockMovements)
            .values({ variantId: variant!.id, change: version.onHand, reason: 'received' });
        }
        await tx.insert(images).values({
          productId: product!.id,
          variantId: variant!.id,
          source: `/samples/${version.picture}.webp`,
          altEn: version.alt,
          position,
        });
      }
      for (const [index, extra] of (sample.extra ?? []).entries()) {
        await tx.insert(images).values({
          productId: product!.id,
          source: `/samples/${extra.picture}.webp`,
          altEn: extra.alt,
          position: 10 + index,
        });
      }
    }

    // Default charges from the build plan. The owner can change them later in admin.
    const [near] = await tx
      .insert(deliveryZones)
      .values({ name: 'Bengaluru area', chargePaise: 4900, daysMin: 2, daysMax: 3 })
      .returning();
    const [state] = await tx
      .insert(deliveryZones)
      .values({ name: 'Rest of Karnataka', chargePaise: 6900, daysMin: 3, daysMax: 5 })
      .returning();
    await tx.insert(deliveryPrefixes).values([
      { prefix: '56', zoneId: near!.id },
      { prefix: '57', zoneId: state!.id },
      { prefix: '58', zoneId: state!.id },
      { prefix: '59', zoneId: state!.id },
    ]);
  });
  return true;
}
