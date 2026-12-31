import type { LoginSettings } from './auth/login.ts';
import type { RazorpaySettings } from './services/razorpay.ts';

/** Everything the store is given by Cloudflare: databases, addresses and secrets. */
export type Settings = LoginSettings &
  RazorpaySettings & {
    DB: { connectionString: string };
    DB_CACHED: { connectionString: string };
    /** Which release is running. Changes with every deployment. */
    RELEASE?: { id: string };
    /** Photo storage. The address of the cloud is public, the secret is not. */
    CLOUDINARY_CLOUD?: string;
    CLOUDINARY_KEY?: string;
    CLOUDINARY_SECRET?: string;
    /** Digits only, with 91 in front. The chat link is hidden while it is empty. */
    WHATSAPP_NUMBER?: string;
    /** Cloudflare's "are you a person" check. Off while the secret is not set. */
    TURNSTILE_SITE_KEY?: string;
    TURNSTILE_SECRET?: string;
  };
