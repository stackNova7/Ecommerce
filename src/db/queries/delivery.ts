import { asc, eq, inArray, ne, and, sql } from 'drizzle-orm';
import type { Zone } from '../../domain/delivery.ts';
import { DeliveryRule, firstRule, type ZoneInput } from '../../domain/delivery-input.ts';
import { isInside } from '../../domain/states.ts';
import type { Db } from '../client.ts';
import { deliveryPrefixes, deliveryZones, settings } from '../schema.ts';

const ruleName = 'delivery';
const toRule = (value: unknown): DeliveryRule => DeliveryRule.safeParse(value).data ?? firstRule;

export type EditorZone = Zone & { id: string; name: string };

/** Every delivery area as the owner wrote it, also those that are switched off. */
export async function readZones(db: Db): Promise<{ zones: EditorZone[]; rule: DeliveryRule }> {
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
      rule: sql<unknown>`(select value from ${settings} where name = ${ruleName})`,
    })
    .from(deliveryZones)
    .leftJoin(deliveryPrefixes, eq(deliveryPrefixes.zoneId, deliveryZones.id))
    .groupBy(deliveryZones.id)
    .orderBy(asc(deliveryZones.chargePaise), asc(deliveryZones.name));
  const rule = rows.length ? toRule(rows[0]!.rule) : await readRule(db);
  return { zones: rows.map(({ rule: _, ...zone }) => zone), rule };
}

async function readRule(db: Db): Promise<DeliveryRule> {
  const [row] = await db.select().from(settings).where(eq(settings.name, ruleName));
  return toRule(row?.value);
}

/** What shoppers are charged. Places outside the home state are left out while the limit is on. */
export async function listZones(db: Db): Promise<Zone[]> {
  const { zones, rule } = await readZones(db);
  return zones
    .map(({ id: _, name: __, ...zone }) => ({
      ...zone,
      prefixes: rule.homeStateOnly
        ? zone.prefixes.filter((prefix) => isInside(prefix, rule.homeState))
        : zone.prefixes,
    }))
    .filter((zone) => zone.prefixes.length > 0);
}

export async function saveRule(db: Db, rule: DeliveryRule) {
  await db
    .insert(settings)
    .values({ name: ruleName, value: rule })
    .onConflictDoUpdate({ target: settings.name, set: { value: rule, updatedAt: sql`now()` } });
}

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
    const rule = await readRule(tx);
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
