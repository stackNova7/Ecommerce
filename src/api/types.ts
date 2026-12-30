import type { Viewer } from '../auth/viewer.ts';
import type { Settings } from '../settings.ts';

export type ApiEnv = { Bindings: Settings; Variables: { viewer: Viewer } };
