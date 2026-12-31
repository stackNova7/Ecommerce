import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { bindings, defineConfig, triggers } from 'cf/config';

/** Which copy of the store this is. An unknown mode counts as live, so test tools stay off. */
const copies: Record<string, 'local' | 'test'> = {
  development: 'local',
  laptop: 'local',
  test: 'test',
};

const laptopDatabase = process.env.APP_DATABASE_URL ?? 'postgres://zuno_app:zuno_app@127.0.0.1:5433/zuno';

export default defineConfig(({ mode }) => {
  const copy = copies[mode ?? ''] ?? 'live';
  // On a laptop the key stands in the private file, beside the secrets that belong to it.
  const privateFile = copy === 'local' && existsSync('.dev.vars') ? readFileSync('.dev.vars', 'utf8') : '';
  const razorpayKey = process.env.RAZORPAY_KEY_ID ?? parseEnv(privateFile)['RAZORPAY_KEY_ID'] ?? '';
  return {
    worker: {
      name: copy === 'live' ? 'zuno' : 'zuno-test',
      entrypoint: './src/worker.ts',
      compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'],
      // Timed jobs, in src/jobs.ts.
      triggers: [triggers.scheduled({ schedule: '* * * * *' })],
      env: {
        APP_ENV: bindings.text(copy),
        SITE_URL: bindings.text(process.env.SITE_URL ?? 'http://localhost:4321'),
        TURNSTILE_SITE_KEY: bindings.text(process.env.TURNSTILE_SITE_KEY ?? ''),
        WHATSAPP_NUMBER: bindings.text(process.env.WHATSAPP_NUMBER ?? ''),
        CLOUDINARY_CLOUD: bindings.text(process.env.CLOUDINARY_CLOUD ?? ''),
        CLOUDINARY_KEY: bindings.text(process.env.CLOUDINARY_KEY ?? ''),
        GOOGLE_CLIENT_ID: bindings.text(process.env.GOOGLE_CLIENT_ID ?? ''),
        RAZORPAY_KEY_ID: bindings.text(razorpayKey),
        RELEASE: bindings.versionMetadata(),
        // Remembers reads for 60 seconds. Catalogue pages only.
        DB_CACHED: bindings.hyperdrive({
          id: process.env.HYPERDRIVE_CACHED_ID ?? 'not-set',
          dev: { connectionString: laptopDatabase },
        }),
        // Never remembers reads. Stock, cart, orders and login.
        DB: bindings.hyperdrive({
          id: process.env.HYPERDRIVE_ID ?? 'not-set',
          dev: { connectionString: laptopDatabase },
        }),
        AUTH_SECRET: bindings.secret(),
        // Without these a laptop uses the store's own stand-in for Razorpay.
        ...(razorpayKey
          ? { RAZORPAY_KEY_SECRET: bindings.secret(), RAZORPAY_WEBHOOK_SECRET: bindings.secret() }
          : {}),
        // The laptop copy never sends email and has no visitor check, so it needs no keys.
        ...(copy === 'local'
          ? {}
          : {
              BREVO_API_KEY: bindings.secret(),
              EMAIL_FROM: bindings.secret(),
              TURNSTILE_SECRET: bindings.secret(),
              ...(process.env.CLOUDINARY_CLOUD ? { CLOUDINARY_SECRET: bindings.secret() } : {}),
              ...(process.env.GOOGLE_CLIENT_ID ? { GOOGLE_CLIENT_SECRET: bindings.secret() } : {}),
              ...(copy === 'test' ? { TEST_EMAILS: bindings.secret() } : {}),
            }),
      },
    },
  };
});
