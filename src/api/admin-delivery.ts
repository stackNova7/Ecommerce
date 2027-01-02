import { Hono, type Context } from 'hono';
import { withDb } from '../db/client.ts';
import { aboutCashRule, aboutDeliveryRule, aboutZone } from '../db/queries/about.ts';
import { logged, loggedOnly } from '../db/queries/audit.ts';
import { readZones, removeZone, saveCashRule, saveRule, saveZone } from '../db/queries/delivery.ts';
import { CashInput, DeliveryRule, ZoneInput } from '../domain/delivery-input.ts';
import { fieldProblems } from '../domain/fields.ts';
import { t } from '../i18n/index.ts';
import { staffOnly } from './admin.ts';
import { problem } from './errors.ts';
import { body, idOf } from './input.ts';
import type { ApiEnv } from './types.ts';

export const adminDelivery = new Hono<ApiEnv>();
const owner = staffOnly('owner');

adminDelivery.get('/delivery', owner, async (c) => c.json(await withDb(c.env.DB, readZones)));

adminDelivery.put('/delivery', owner, async (c) => {
  const input = DeliveryRule.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'request');
  await withDb(c.env.DB, (db) =>
    loggedOnly(db, c.var.viewer.id, 'delivery_rule', aboutDeliveryRule, (tx) => saveRule(tx, input.data)),
  );
  return c.json({ saved: true });
});

adminDelivery.put('/delivery/cash', owner, async (c) => {
  const input = CashInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, fieldProblems(input.error));
  await withDb(c.env.DB, (db) =>
    loggedOnly(db, c.var.viewer.id, 'cash_rule', aboutCashRule, (tx) => saveCashRule(tx, input.data)),
  );
  return c.json({ saved: true });
});

const store = async (c: Context<ApiEnv>, existing?: string) => {
  const input = ZoneInput.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'fields', {}, joined(fieldProblems(input.error)));
  const result = await withDb(c.env.DB, (db) =>
    logged(
      db,
      c.var.viewer.id,
      'zone',
      aboutZone,
      existing ?? null,
      (tx) => saveZone(tx, input.data, existing),
      (saved) => (saved.kind === 'saved' ? saved.id : null),
    ),
  );
  switch (result.kind) {
    case 'saved':
      return c.json({ id: result.id });
    case 'missing':
      return problem(c, 404, 'notFound');
    case 'taken':
      return problem(
        c,
        409,
        'fields',
        {},
        {
          prefixes: t('input.prefixTaken', { prefixes: result.prefixes.join(', '), zone: result.zone }),
        },
      );
    case 'outside':
      return problem(
        c,
        409,
        'fields',
        {},
        {
          prefixes: t('input.prefixOutside', { prefixes: result.prefixes.join(', '), state: result.state }),
        },
      );
  }
};

/** All beginnings are typed in one field, so their problems are shown there. */
export function joined(fields: Record<string, string>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, text] of Object.entries(fields)) kept[name.replace(/^prefixes\..*/, 'prefixes')] ??= text;
  return kept;
}

adminDelivery.post('/delivery/zones', owner, (c) => store(c));
adminDelivery.put('/delivery/zones/:id', owner, async (c) => {
  const wanted = idOf(c);
  return wanted ? store(c, wanted) : problem(c, 404, 'notFound');
});
adminDelivery.delete('/delivery/zones/:id', owner, async (c) => {
  const wanted = idOf(c);
  const removed =
    wanted &&
    (await withDb(c.env.DB, (db) =>
      logged(
        db,
        c.var.viewer.id,
        'zone',
        aboutZone,
        wanted,
        (tx) => removeZone(tx, wanted),
        (done) => (done ? wanted : null),
      ),
    ));
  return removed ? c.json({ removed: true }) : problem(c, 404, 'notFound');
});
