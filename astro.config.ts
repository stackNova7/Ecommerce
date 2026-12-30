import cloudflare from '@astrojs/cloudflare';
import react from '@astrojs/react';
import { defineConfig } from 'astro/config';

export default defineConfig({
  site: process.env.SITE_URL ?? 'http://localhost:4321',
  output: 'server',
  // Login sessions live in Postgres, so Astro's own session store is off.
  session: false,
  trailingSlash: 'never',
  adapter: cloudflare({ imageService: 'passthrough' }),
  integrations: [react()],
  devToolbar: { enabled: false },
  // Without this, style settings from folders above this project would be picked up.
  vite: { css: { postcss: {} } },
});
