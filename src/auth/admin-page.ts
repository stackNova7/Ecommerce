import type { AstroGlobal } from 'astro';
import { settings } from '../server.ts';
import { findViewer, staffAccess, type StaffRole, type Viewer } from './viewer.ts';

/** Every admin page starts here. Answers with the staff member, or with the page to show instead. */
export async function openAdmin(astro: AstroGlobal, ...roles: StaffRole[]): Promise<Viewer | Response> {
  const viewer = await findViewer(settings, astro.request.headers);
  const access = staffAccess(viewer);
  if (access === 'sign_in' || access === 'sign_in_again') {
    return astro.redirect(`/login?next=${encodeURIComponent(astro.url.pathname)}`);
  }
  if (access === 'not_staff' || !viewer?.role || !roles.includes(viewer.role)) {
    return astro.rewrite('/admin/refused');
  }
  astro.response.headers.set('cache-control', 'private, no-store');
  return viewer;
}
