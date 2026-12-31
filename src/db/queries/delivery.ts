import { asc, eq, inArray, ne, and, sql } from 'drizzle-orm';
import { firstCashRule, type CashRule } from '../../domain/cash.ts';
import type { Zone } from '../../domain/delivery.ts';
import { CashInput, DeliveryRule, firstRule, type ZoneInput } from '../../domain/delivery-input.ts';
import { isInside } from '../../domain/states.ts';
import type { Db } from '../client.ts';
import { deliveryPrefixes, deliveryZones, settings } from '../schema.ts';

/** The owner's decisions, and what holds until the owner has decided. */
type Rules = { rule: DeliveryRule; cash: CashRule };
const toRules = (saved: Record<string, unknown> | null): Rules => ({
  rule: DeliveryRule.safeParse(saved?.['delivery']).data ?? firstRule,
  cash: CashInput.safeParse(saved?.['cash']).data ?? firstCashRule,
});
const savedRules = sql<Record<string, unknown> | null>`(
  select json_object_agg(name, value) from ${settings} where name in ('delivery', 'cash'))`;

export type EditorZone = Zone & { id: string; name: string };

/** Every delivery area as the owner wrote it, also those that are switched off, and the rules. */
export async function readZones(db: Db): Promise<{ zones: EditorZone[] } & Rules> {
  const rows = await db
    .select({
      id: deliveryZones.id,
      name: deliveryZones.name,
      prefixes: sql<
        string[]
      >`coalesce(array_agg(${deliveryPrefixes.prefix} order by ${deliveryPrefixes.prefix})
        filter (where ${deliveryPrefixes.prefix} is not null), '{}')`,
      chargePaise: deliveryZones.chargePaise,
      daysMin: deliveryZones.daysMin,
      daysMax: deliveryZones.daysMax,
      cashAllowed: deliveryZones.cashAllowed,
      isActive: deliveryZones.isActive,
      saved: savedRules,
    })
    .from(deliveryZones)
    .leftJoin(deliveryPrefixes, eq(deliveryPrefixes.zoneId, deliveryZones.id))
    .groupBy(deliveryZones.id)
    .orderBy(asc(deliveryZones.chargePaise), asc(deliveryZones.name));
  const rules = rows.length ? toRules(rows[0]!.saved) : await readRules(db);
  return { zones: rows.map(({ saved: _, ...zone }) => zone), ...rules };
}

async function readRules(db: Db): Promise<Rules> {
  const { rows } = await db.execute<{ saved: Record<string, unknown> | null }>(
    sql`select ${savedRules} as saved`,
  );
  return toRules(rows[0]!.saved);
}

/** What shoppers are charged. Places outside the home state are left out while the limit is on. */
export async function readDelivery(db: Db): Promise<{ zones: Zone[]; cash: CashRule }> {
  const { zones, rule, cash } = await readZones(db);
  const open = zones
    .map(({ id: _, name: __, ...zone }) => ({
      ...zone,
      prefixes: rule.homeStateOnly
        ? zone.prefixes.filter((prefix) => isInside(prefix, rule.homeState))
        : zone.prefixes,
    }))
    .filter((zone) => zone.prefixes.length > 0);
  return { zones: open, cash };
}

async function saveSetting(db: Db, name: string, value: object) {
  await db
    .insert(settings)
    .values({ name, value })
    .onConflictDoUpdate({ target: settings.name, set: { value, updatedAt: sql`now()` } });
}
export const saveRule = (db: Db, rule: DeliveryRule) => saveSetting(db, 'delivery', rule);
export const saveCashRule = (db: Db, rule: CashRule) => saveSetting(db, 'cash', rule);

export type ZoneResult =
  | { kind: 'saved'; id: string }
  | { kind: 'missing' }
  | { kind: 'taken'; prefixes: string[]; zone: string }
  | { kind: 'outside'; prefixes: string[]; state: string };

export async function saveZone(db: Db, input: ZoneInput, id?: string): Promise<ZoneResult> {
  const { prefixes, ...fields } = input;
  return db.transaction(async (tx) => {
    // One area at a time, so two saves can never claim the same pincodes.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('delivery-zones'))`);
    const { rule } = await readRules(tx);
    const outside = rule.homeStateOnly ? prefixes.filter((prefix) => !isInside(prefix, rule.homeState)) : [];
    if (outside.length) return { kind: 'outside', prefixes: outside, state: rule.homeState };

    const taken = await tx
      .select({ prefix: deliveryPrefixes.prefix, zone: deliveryZones.name })
      .from(deliveryPrefixes)
      .innerJoin(deliveryZones, eq(deliveryZones.id, deliveryPrefixes.zoneId))
      .where(
        and(inArray(deliveryPrefixes.prefix, prefixes), id ? ne(deliveryPrefixes.zoneId, id) : undefined),
      )
      .orderBy(asc(deliveryPrefixes.prefix));
    if (taken.length) {
      const zone = taken[0]!.zone;
      return {
        kind: 'taken',
        zone,
        prefixes: taken.filter((row) => row.zone === zone).map((row) => row.prefix),
      };
    }

    if (id) {
      const changed = await tx.update(deliveryZones).set(fields).where(eq(deliveryZones.id, id));
      if (!changed.rowCount) return { kind: 'missing' };
      await tx.delete(deliveryPrefixes).where(eq(deliveryPrefixes.zoneId, id));
    } else {
      const [added] = await tx.insert(deliveryZones).values(fields).returning({ id: deliveryZones.id });
      id = added!.id;
    }
    const zoneId = id;
    await tx.insert(deliveryPrefixes).values(prefixes.map((prefix) => ({ prefix, zoneId })));
    return { kind: 'saved', id };
  });
}

export async function removeZone(db: Db, id: string): Promise<boolean> {
  const removed = await db.delete(deliveryZones).where(eq(deliveryZones.id, id));
  return Boolean(removed.rowCount);
}
