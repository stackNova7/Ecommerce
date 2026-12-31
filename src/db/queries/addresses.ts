import { and, desc, eq, sql } from 'drizzle-orm';
import { mostAddresses, type Address, type AddressInput } from '../../domain/address.ts';
import type { State } from '../../domain/states.ts';
import type { Db } from '../client.ts';
import { addresses, users } from '../schema.ts';

/** Every query here names the person, so nobody can reach an address by guessing its id. */
const own = (userId: string, id: string) => and(eq(addresses.userId, userId), eq(addresses.id, id));

export async function listAddresses(db: Db, userId: string): Promise<Address[]> {
  return db
    .select({
      id: addresses.id,
      name: addresses.name,
      phone: addresses.phone,
      line1: addresses.line1,
      line2: addresses.line2,
      city: addresses.city,
      state: sql<State>`${addresses.state}`,
      pincode: addresses.pincode,
      isDefault: addresses.isDefault,
    })
    .from(addresses)
    .where(eq(addresses.userId, userId))
    .orderBy(desc(addresses.isDefault), desc(addresses.createdAt), addresses.id);
}

/** Changes by one person wait for each other, so there is always exactly one default. */
const lockPerson = (tx: Db, userId: string) =>
  tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');

export async function saveAddress(
  db: Db,
  userId: string,
  input: AddressInput,
  id?: string,
): Promise<'saved' | 'missing' | 'full'> {
  return db.transaction(async (tx) => {
    await lockPerson(tx, userId);
    const held = await tx
      .select({ id: addresses.id, isDefault: addresses.isDefault })
      .from(addresses)
      .where(eq(addresses.userId, userId));
    const before = held.find((address) => address.id === id);
    if (id && !before) return 'missing';
    if (!id && held.length >= mostAddresses) return 'full';

    // The first address is the default, and the default stays one until another takes its place.
    const isDefault = input.isDefault || (before?.isDefault ?? !held.length);
    if (isDefault && !before?.isDefault) {
      await tx.update(addresses).set({ isDefault: false }).where(eq(addresses.userId, userId));
    }
    if (id) {
      await tx
        .update(addresses)
        .set({ ...input, isDefault })
        .where(own(userId, id));
    } else await tx.insert(addresses).values({ ...input, isDefault, userId });
    return 'saved';
  });
}

export async function deleteAddress(db: Db, userId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockPerson(tx, userId);
    const [gone] = await tx
      .delete(addresses)
      .where(own(userId, id))
      .returning({ isDefault: addresses.isDefault });
    if (gone?.isDefault) {
      await tx.execute(sql`
        update addresses set is_default = true where id = (
          select id from addresses where user_id = ${userId} order by created_at desc, id limit 1)`);
    }
    return Boolean(gone);
  });
}
