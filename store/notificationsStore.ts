import { create } from 'zustand';
import type { NotificationItem } from '@/domain/projectors';
import {
  listNotifications,
  type NotificationDto,
} from '@/services/backend/api';
import { isBackendLive } from '@/services/backend/config';

const MIN_REFRESH_MS = 15_000;

let inFlight: Promise<void> | null = null;
let lastFetchedAt = 0;
let lastFetchedDid: string | null = null;

/** Normalise a feed-api notification row into a projected notification item. */
export function mapServerNotification(
  row: NotificationDto,
  activeDid: string,
): NotificationItem {
  const extra = row as NotificationDto & Record<string, unknown>;
  const groupId =
    typeof extra.groupId === 'string' && extra.groupId
      ? extra.groupId
      : typeof extra.projectId === 'string' && extra.projectId
        ? extra.projectId
        : undefined;
  const inviteRole =
    typeof extra.inviteRole === 'string'
      ? extra.inviteRole
      : typeof extra.role === 'string'
        ? extra.role
        : undefined;
  const inviteStatus =
    typeof extra.inviteStatus === 'string'
      ? extra.inviteStatus
      : typeof extra.status === 'string'
        ? extra.status
        : undefined;
  const targetRoute =
    typeof extra.targetRoute === 'string' && extra.targetRoute
      ? extra.targetRoute
      : undefined;
  const campaignId =
    typeof extra.campaignId === 'string' && extra.campaignId
      ? extra.campaignId
      : undefined;
  return {
    id: `server-${row.id}`,
    title: row.title || row.body || 'Notification',
    body: row.body,
    ts: new Date(row.ts ?? Date.now()).toISOString(),
    forDid: activeDid,
    type: row.type ?? 'server',
    read: row.read,
    targetRoute,
    campaignId,
    groupId,
    inviteRole,
    inviteStatus,
  };
}

interface NotificationsState {
  items: NotificationItem[];
  did: string | null;
  loading: boolean;
  error: string | null;
  refresh: (did: string, force?: boolean) => Promise<void>;
  clear: () => void;
}

export const useNotificationsStore = create<NotificationsState>((set) => ({
  items: [],
  did: null,
  loading: false,
  error: null,

  refresh: async (did, force = false) => {
    if (!isBackendLive || !did) {
      set({ items: [], did, loading: false, error: null });
      return;
    }
    if (
      !force &&
      lastFetchedDid === did &&
      Date.now() - lastFetchedAt < MIN_REFRESH_MS
    ) {
      return;
    }
    if (inFlight) return inFlight;
    set({ loading: true, error: null });
    inFlight = listNotifications(did)
      .then((rows) => {
        lastFetchedAt = Date.now();
        lastFetchedDid = did;
        set({
          items: rows.map((row) => mapServerNotification(row, did)),
          did,
          loading: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        lastFetchedAt = Date.now();
        lastFetchedDid = did;
        set({
          loading: false,
          error:
            error instanceof Error ? error.message : 'Failed to load notifications',
        });
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  },

  clear: () => set({ items: [], did: null, loading: false, error: null }),
}));
