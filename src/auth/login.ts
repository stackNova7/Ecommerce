import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { betterAuth } from 'better-auth/minimal';
import { emailOTP } from 'better-auth/plugins/email-otp';
import type { Db } from '../db/client.ts';
import { accounts, sessions, users, verifications } from '../db/schema.ts';
import { sendEmail, type EmailSettings } from '../services/email.ts';

export type LoginSettings = EmailSettings & {
  AUTH_SECRET: string;
  SITE_URL: string;
  /** Google sign-in is offered once both are set. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};

const day = 60 * 60 * 24;

/**
 * Better Auth keeps the codes and sessions. It is only called through our own routes in
 * src/api/login.ts, which add exact limits and shopper-friendly messages.
 */
export function createLogin(db: Db, settings: LoginSettings, onEmailError?: (error: unknown) => void) {
  return betterAuth({
    appName: 'ZUNO',
    baseURL: settings.SITE_URL,
    secret: settings.AUTH_SECRET,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: { user: users, session: sessions, account: accounts, verification: verifications },
    }),
    session: { expiresIn: 30 * day, updateAge: day },
    advanced: {
      cookiePrefix: 'zuno',
      database: { generateId: 'uuid' },
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] },
    },
    ...(settings.GOOGLE_CLIENT_ID && settings.GOOGLE_CLIENT_SECRET
      ? {
          socialProviders: {
            google: { clientId: settings.GOOGLE_CLIENT_ID, clientSecret: settings.GOOGLE_CLIENT_SECRET },
          },
        }
      : {}),
    telemetry: { enabled: false },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 5 * 60,
        allowedAttempts: 3,
        storeOTP: 'hashed',
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== 'sign-in') return;
          try {
            await sendEmail(settings, db, {
              to: email,
              subject: `${otp} is your ZUNO sign-in code`,
              text: `Your ZUNO sign-in code is ${otp}. It works for 5 minutes.\n\nIf you did not ask for it, ignore this email. Never share this code with anyone.`,
            });
          } catch (error) {
            onEmailError?.(error);
          }
        },
      }),
    ],
  });
}
