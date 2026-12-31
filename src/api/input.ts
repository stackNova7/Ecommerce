import type { Context } from 'hono';
import { z } from 'zod';

export const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());

/** Cloudflare writes this header itself, so a visitor cannot fake it. */
export const visitorAddress = (c: Context) => c.req.header('cf-connecting-ip') ?? 'unknown';

export const body = (c: Context): Promise<unknown> => c.req.json().catch(() => null);

/** The id in the address of the request, or null when it cannot be one. */
export const idOf = (c: Context) => z.uuid().safeParse(c.req.param('id')).data ?? null;
