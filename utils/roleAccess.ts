import type { Role } from '@/types/user';

/**
 * Profile roles are self-asserted workspace preferences. Unknown or missing
 * values (legacy/demo identities) keep the default Creator workspace so old
 * accounts and seeded demo personas do not lose access unexpectedly.
 */
export const PROFILE_ROLES: readonly Role[] = [
  'creator',
  'freelancer',
  'investor',
  'supporter',
];

export function normalizeProfileRole(role?: string | null): Role {
  const value = typeof role === 'string' ? role.trim().toLowerCase() : '';
  return (PROFILE_ROLES as readonly string[]).includes(value)
    ? (value as Role)
    : 'creator';
}

/** Publishing IP records is the Creator workspace. */
export function canPublishIdea(role?: string | null): boolean {
  return normalizeProfileRole(role) === 'creator';
}

/** Creating projects/campaigns from scratch is the Creator workspace. */
export function canCreateCampaign(role?: string | null): boolean {
  return normalizeProfileRole(role) === 'creator';
}
