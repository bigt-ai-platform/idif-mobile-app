import type { NotificationItem } from '@/domain/projectors';

/**
 * Older projections pointed funding notifications at `/funding/<id>`, which is
 * not a route. Rewrite those to the real campaign detail route.
 */
export function normalizeNotificationRoute(route?: string): string | null {
  if (!route) return null;
  const legacyCampaign = route.match(/^\/funding\/([0-9a-zA-Z_-]+)\/?$/);
  if (
    legacyCampaign &&
    !['create', 'campaign', 'support', 'backers'].includes(legacyCampaign[1])
  ) {
    return `/funding/campaign/${legacyCampaign[1]}`;
  }
  return route;
}

/** Route a tapped notification to the screen that can act on it. */
export function resolveNotificationRoute(item: NotificationItem): string | null {
  const explicit = normalizeNotificationRoute(item.targetRoute);
  if (explicit) return explicit;
  if (item.campaignId) return `/funding/campaign/${item.campaignId}`;
  if (item.type === 'invitation') {
    if (item.groupId && item.inviteStatus !== 'accepted') {
      return `/join/${item.groupId}`;
    }
    return '/(tabs)/projects';
  }
  if (item.type === 'member-joined' || item.type === 'transfer') {
    return item.groupId
      ? `/(tabs)/projects/${item.groupId}/team`
      : '/(tabs)/projects';
  }
  if (item.type === 'worklog') {
    return item.groupId
      ? `/(tabs)/projects/${item.groupId}/team`
      : '/(tabs)/projects';
  }
  if (item.type === 'license') return '/ip/licenses';
  if (item.type === 'task') return '/tasks';
  if (item.type === 'identity') return '/(tabs)/profile/identity';
  if (item.type === 'billing') return '/(tabs)/profile/billing';
  return null;
}

/** Only pending invitations addressed to a real project can be accepted inline. */
export function shouldShowInviteActions(item: NotificationItem): boolean {
  return (
    item.type === 'invitation' &&
    Boolean(item.groupId) &&
    item.inviteStatus !== 'accepted'
  );
}
