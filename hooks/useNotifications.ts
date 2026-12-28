import { useCallback, useEffect, useMemo } from 'react';
import type { NotificationItem } from '@/domain/projectors';
import { useIdifState } from '@/hooks/useIdifState';
import { useAuthStore } from '@/store/authStore';
import { useProfileStore } from '@/store/profileStore';
import { useNotificationsStore } from '@/store/notificationsStore';

export interface UseNotificationsResult {
  /** Projection + server notifications addressed to the active DID. */
  notifications: NotificationItem[];
  /** Local and server read ids, ready for `NotificationGroup`. */
  readIds: string[];
  /** Count of notifications that have not been read or dismissed. */
  unreadCount: number;
  loading: boolean;
  error: string | null;
  refresh: (force?: boolean) => Promise<void>;
}

/**
 * Single source of truth for the notifications list and the unread dot on the
 * bell icons. Server notifications are cached in a shared store so every
 * header does not refetch them on mount.
 */
export function useNotifications(): UseNotificationsResult {
  const state = useIdifState();
  const activeDid = useAuthStore((s) => s.activeDid);
  const readIds = useProfileStore((s) => s.readNotificationIds);
  const dismissedIds = useProfileStore((s) => s.dismissedNotificationIds);

  const serverItems = useNotificationsStore((s) => s.items);
  const serverDid = useNotificationsStore((s) => s.did);
  const loading = useNotificationsStore((s) => s.loading);
  const error = useNotificationsStore((s) => s.error);
  const refreshServer = useNotificationsStore((s) => s.refresh);

  useEffect(() => {
    if (!activeDid) return;
    void refreshServer(activeDid);
  }, [activeDid, refreshServer]);

  const serverForDid = useMemo(
    () => (serverDid === activeDid ? serverItems : []),
    [serverDid, activeDid, serverItems],
  );

  const notifications = useMemo(() => {
    const seen = new Set<string>();
    return [...serverForDid, ...state.notifications].filter((n) => {
      if (n.forDid && n.forDid !== activeDid) return false;
      if (dismissedIds.includes(n.id)) return false;
      if (seen.has(n.id)) return false;
      seen.add(n.id);
      return true;
    });
  }, [state.notifications, serverForDid, activeDid, dismissedIds]);

  const readAllIds = useMemo(
    () => [
      ...readIds,
      ...serverForDid.filter((item) => item.read).map((item) => item.id),
    ],
    [readIds, serverForDid],
  );

  const unreadCount = useMemo(
    () =>
      notifications.filter((item) => !readAllIds.includes(item.id)).length,
    [notifications, readAllIds],
  );

  const refresh = useCallback(
    (force = true) =>
      activeDid ? refreshServer(activeDid, force) : Promise.resolve(),
    [activeDid, refreshServer],
  );

  return {
    notifications,
    readIds: readAllIds,
    unreadCount,
    loading,
    error,
    refresh,
  };
}
