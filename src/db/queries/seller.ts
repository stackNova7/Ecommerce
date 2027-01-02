import { asc, eq } from 'drizzle-orm';
import type { SellerInput } from '../../domain/invoice.ts';
import type { Db } from '../client.ts';
import { sellers } from '../schema.ts';

/** There is one seller for now: the store itself. */
export async function sellerId(db: Db): Promise<string> {
  const [seller] = await db.select({ id: sellers.id }).from(sellers).orderBy(asc(sellers.createdAt)).limit(1);
  if (seller) return seller.id;
  const [added] = await db.insert(sellers).values({ name: 'ZUNO' }).returning({ id: sellers.id });
  return added!.id;
}

/** The business as the owner has typed it. Empty at first. */
export async function readSeller(db: Db): Promise<SellerInput> {
  const [seller] = await db
    .select({ legalName: sellers.legalName, address: sellers.address })
    .from(sellers)
    .orderBy(asc(sellers.createdAt))
    .limit(1);
  return { legalName: seller?.legalName ?? '', address: seller?.address ?? '' };
}

export async function saveSeller(db: Db, input: SellerInput) {
  await db
    .update(sellers)
    .set(input)
    .where(eq(sellers.id, await sellerId(db)));
}
