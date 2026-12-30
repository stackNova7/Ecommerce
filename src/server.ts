import { env } from 'cloudflare:workers';
import type { Settings } from './settings.ts';

export const settings = env as unknown as Settings;
