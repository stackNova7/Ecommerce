import { z } from 'zod';
import { t } from '../i18n/index.ts';

/** What each of them may do is in the plan, and every route says whom it lets in. */
export const staffRoleNames = ['owner', 'packer', 'support'] as const;

export const StaffInput = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email(t('error.email'))),
  role: z.enum(staffRoleNames, { error: t('input.role') }),
});
export type StaffInput = z.infer<typeof StaffInput>;
