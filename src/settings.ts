import type { LoginSettings } from './auth/login.ts';

/** Everything the store is given by Cloudflare: databases, addresses and secrets. */
export type Settings = LoginSettings & {
  DB: { connectionString: string };
  DB_CACHED: { connectionString: string };
  /** Which release is running. Changes with every deployment. */
  RELEASE?: { id: string };
  /** Cloudflare's "are you a person" check. Off while the secret is not set. */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
};
