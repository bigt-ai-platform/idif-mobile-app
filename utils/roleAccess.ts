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

/**
 * Starting a funding campaign is open to every profile role and plan tier.
 * Profile roles are self-asserted workspace preferences and must not block
 * an idea owner from raising funding.
 */
export function canCreateCampaign(_role?: string | null): boolean {
  return true;
}
