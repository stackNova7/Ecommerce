import type { Facts, About } from '../../domain/log.ts';
import { dayOf } from '../../domain/coupon-input.ts';
import { optionText } from '../../domain/options.ts';
import type { Db } from '../client.ts';
import { readCartCoupon } from './coupons.ts';
import { readZones } from './delivery.ts';
import { readDepartments, readProducts } from './products.ts';
import { readStaffReview } from './reviews.ts';
import { readSeller } from './seller.ts';

/* What things in the store are like, in the words of the change log */

export async function aboutProducts(db: Db, ids: string[]): Promise<Map<string, About>> {
  const products = await readProducts(db, ids);
  const departments = new Map((await readDepartments(db)).map((one) => [one.id, one]));
  return new Map(
    products.map((product) => {
      const department = departments.get(product.departmentId);
      const details = (department?.details ?? []).flatMap(({ key, label }) => {
        const value = product.attributes?.[key];
        return value === undefined ? [] : [`${label}: ${value}`];
      });
      const facts: Facts = {
        name: product.name,
        nameHi: product.nameHi,
        department: department?.name ?? null,
        status: product.status,
        description: product.description,
        descriptionHi: product.descriptionHi,
        details: details.join(', '),
        countryOfOrigin: product.countryOfOrigin,
        hsnCode: product.hsnCode,
        isReturnable: product.isReturnable,
        pictures: product.pictures.map((picture) => picture.alt).join(', '),
      };
      for (const version of product.versions) {
        facts[`version|${version.sku}`] = optionText(version.options);
        facts[`pricePaise|${version.sku}`] = version.pricePaise;
        facts[`mrpPaise|${version.sku}`] = version.mrpPaise;
        facts[`onHand|${version.sku}`] = version.onHand;
        facts[`weightGrams|${version.sku}`] = version.weightGrams;
      }
      return [product.id, { name: product.name, facts }];
    }),
  );
}
export const aboutProduct = async (db: Db, id: string) => (await aboutProducts(db, [id])).get(id) ?? null;

export async function aboutDepartment(db: Db, id: string): Promise<About | null> {
  const department = (await readDepartments(db)).find((one) => one.id === id);
  if (!department) return null;
  const { name, nameHi, position } = department;
  const details = department.details.map(({ label, unit, choices }) =>
    [label, unit && `(${unit})`, choices.length && `(${choices.join(', ')})`].filter(Boolean).join(' '),
  );
  return { name, facts: { name, nameHi, position, details: details.join('; ') } };
}

export async function aboutCoupon(db: Db, id: string): Promise<About | null> {
  const coupon = await readCartCoupon(db, id, { userId: null });
  if (!coupon) return null;
  const { code, kind, value, minimumPaise, capPaise, startsAt, endsAt, maxUses, maxPerPerson, isActive } =
    coupon;
  return {
    name: code,
    facts: {
      percent: kind === 'percent' ? value : null,
      amountPaise: kind === 'amount' ? value : null,
      minimumPaise,
      capPaise,
      firstDay: dayOf(startsAt),
      // It ends when the next day begins.
      lastDay: endsAt ? dayOf(endsAt - 1) : null,
      maxUses,
      maxPerPerson,
      isActive,
    },
  };
}

export async function aboutZone(db: Db, id: string): Promise<About | null> {
  const zone = (await readZones(db)).zones.find((one) => one.id === id);
  if (!zone) return null;
  const { id: _, prefixes, ...facts } = zone;
  return { name: zone.name, facts: { ...facts, prefixes: prefixes.join(', ') } };
}
export const aboutDeliveryRule = async (db: Db): Promise<About> => ({
  name: '',
  facts: { ...(await readZones(db)).rule },
});
export const aboutCashRule = async (db: Db): Promise<About> => ({
  name: '',
  facts: { ...(await readZones(db)).cash },
});
export const aboutBusiness = async (db: Db): Promise<About> => ({
  name: '',
  facts: { ...(await readSeller(db)) },
});

export async function aboutReview(db: Db, id: string): Promise<About | null> {
  const review = await readStaffReview(db, id);
  if (!review) return null;
  const { product, name, hiddenReason, reply } = review;
  return { name: [product, name].filter(Boolean).join(', '), facts: { hidden: hiddenReason, reply } };
}
