import { sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { createLogin } from '../auth/login.ts';
import { withDb } from '../db/client.ts';
import { useLimit } from '../db/queries/limits.ts';
import { logError } from '../services/log.ts';
import { isPerson } from '../services/person-check.ts';
import { problem } from './errors.ts';
import type { ApiEnv } from './types.ts';

const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const CodeRequest = z.object({ email: Email, person: z.string().max(4096).default('') });
const CodeCheck = z.object({
  email: Email,
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
});

const codesPerEmail = { max: 5, minutes: 60 };
const codesPerAddress = { max: 20, minutes: 60 };
const triesPerAddress = { max: 30, minutes: 15 };

const visitorAddress = (c: Context) => c.req.header('cf-connecting-ip') ?? 'unknown';
const body = (c: Context) => c.req.json().catch(() => null);

export const login = new Hono<ApiEnv>();

login.post('/code', async (c) => {
  const input = CodeRequest.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'email');
  const { email, person } = input.data;
  const ip = visitorAddress(c);

  if (c.env.TURNSTILE_SECRET && !(await isPerson(c.env.TURNSTILE_SECRET, person, ip))) {
    return problem(c, 403, 'robot');
  }

  return withDb(c.env.DB, async (db) => {
    const byAddress = await useLimit(db, `login-code:ip:${ip}`, codesPerAddress.max, codesPerAddress.minutes);
    if (!byAddress.allowed) return problem(c, 429, 'tooManyCodes', { minutes: byAddress.retryMinutes });
    const byEmail = await useLimit(db, `login-code:email:${email}`, codesPerEmail.max, codesPerEmail.minutes);
    if (!byEmail.allowed) return problem(c, 429, 'tooManyCodes', { minutes: byEmail.retryMinutes });

    let sent = true;
    await db.transaction(async (tx) => {
      // One at a time for each email, so after a double press the newest email holds the code that works.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`login-code:${email}`}))`);
      const auth = createLogin(tx, c.env, (error) => {
        sent = false;
        logError('Login email failed', error);
      });
      await auth.api.sendVerificationOTP({ body: { email, type: 'sign-in' } });
    });
    return sent ? c.json({ sent: true }) : problem(c, 502, 'emailNotSent');
  });
});

login.post('/check', async (c) => {
  const input = CodeCheck.safeParse(await body(c));
  if (!input.success) return problem(c, 400, 'code');
  const { email, code } = input.data;

  return withDb(c.env.DB, async (db) => {
    const tries = await useLimit(
      db,
      `login-try:ip:${visitorAddress(c)}`,
      triesPerAddress.max,
      triesPerAddress.minutes,
    );
    if (!tries.allowed) return problem(c, 429, 'tooManyCodes', { minutes: tries.retryMinutes });

    const answer = await createLogin(db, c.env).api.signInEmailOTP({
      body: { email, otp: code },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    if (!answer.ok) {
      const reason = ((await answer.json().catch(() => null)) as { code?: string } | null)?.code;
      if (reason === 'OTP_EXPIRED') return problem(c, 400, 'oldCode');
      if (reason === 'TOO_MANY_ATTEMPTS') return problem(c, 400, 'tooManyTries');
      if (reason === 'INVALID_OTP') return problem(c, 400, 'wrongCode');
      console.error('Login failed', answer.status, reason);
      return problem(c, 500, 'title');
    }
    for (const cookie of answer.headers.getSetCookie()) c.header('set-cookie', cookie, { append: true });
    return c.json({ signedIn: true });
  });
});

login.post('/out', (c) =>
  withDb(c.env.DB, async (db) => {
    const answer = await createLogin(db, c.env).api.signOut({ headers: c.req.raw.headers, asResponse: true });
    for (const cookie of answer.headers.getSetCookie()) c.header('set-cookie', cookie, { append: true });
    return c.json({ signedOut: true });
  }),
);
