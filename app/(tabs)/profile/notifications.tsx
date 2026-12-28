import React, { useState, useMemo, useCallback } from "react";
import { View, ScrollView, StatusBar, Text, Pressable } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import { Header } from "@/components/ui/Header";
import {
  NotificationFilters,
  NotificationGroup,
  NotificationsEmpty,
  type NotificationFilterKey,
} from "@/components/features/notifications";
import { useNotifications } from "@/hooks/useNotifications";
import { useAuthStore } from "@/store/authStore";
import { useProfileStore } from "@/store/profileStore";
import type { NotificationItem } from "@/domain/projectors";
import { useNow } from "@/hooks/useNow";
import { useT } from "@/hooks/useT";
import { isBackendLive } from "@/services/backend/config";
import { syncBackendState } from "@/services/backend/sync";

export default function NotificationsScreen() {
  const router = useRouter();
  const { t } = useT();
  const activeDid = useAuthStore((s) => s.activeDid);

  const markRead = useProfileStore((s) => s.markNotificationRead);
  const markAllRead = useProfileStore((s) => s.markAllNotificationsRead);
  const dismiss = useProfileStore((s) => s.dismissNotification);

  const [filter, setFilter] = useState<NotificationFilterKey>("all");

  const {
    notifications: activeNotifications,
    readIds: allReadIds,
    refresh,
  } = useNotifications();

  // Opening the inbox is a natural refresh point: an invitation accepted on
  // another device updates the project roster and generates the owner notice.
  useFocusEffect(
    useCallback(() => {
      if (isBackendLive && activeDid) {
        void syncBackendState(activeDid).catch((error) =>
          console.warn("backend sync failed", error),
        );
      }
      void refresh(true);
    }, [activeDid, refresh]),
  );

  // Apply tab filter
  const filteredNotifications = useMemo(() => {
    switch (filter) {
      case "invitations":
        return activeNotifications.filter(
          (n) => n.type === "invitation" || n.type === "member-joined",
        );
      case "funding":
        return activeNotifications.filter(
          (n) =>
            n.type === "pledge-received" ||
            n.type === "milestone-reached" ||
            n.campaignId,
        );
      case "tasks":
        return activeNotifications.filter((n) => n.type === "task");
      case "account":
        return activeNotifications.filter(
          (n) =>
            n.type === "billing" ||
            n.type === "identity" ||
            n.type === "transfer" ||
            n.type === "license",
        );
      case "all":
      default:
        return activeNotifications;
    }
  }, [activeNotifications, filter]);

  // Split into Today vs Earlier (last 24 hours vs before)
  const now = useNow();
  const oneDayAgo = now - 24 * 60 * 60 * 1000;
  const todayItems: NotificationItem[] = [];
  const earlierItems: NotificationItem[] = [];

  filteredNotifications.forEach((n) => {
    const time = n.ts ? Date.parse(n.ts) : 0;
    if (time >= oneDayAgo) {
      todayItems.push(n);
    } else {
      earlierItems.push(n);
    }
  });

  const handleMarkAllRead = () => {
    markAllRead(activeNotifications.map((n) => n.id));
  };

  return (
    <SafeAreaView className="flex-1 bg-background">
      <StatusBar barStyle="light-content" backgroundColor="#14110C" />
      <Header
        title={t("notifications.title", "Notifications")}
        onBack={() => router.back()}
        rightElement={
          activeNotifications.length > 0 ? (
            <Pressable onPress={handleMarkAllRead} hitSlop={8}>
              <Text className="text-xs font-semibold text-primary">
                {t("notifications.markAllRead", "Mark all read")}
              </Text>
            </Pressable>
          ) : undefined
        }
      />

      <NotificationFilters activeFilter={filter} onChangeFilter={setFilter} />

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingVertical: 16, paddingBottom: 40 }}
      >
        {filteredNotifications.length === 0 ? (
          <NotificationsEmpty />
        ) : (
          <>
            <NotificationGroup
              title={t("notifications.today", "Today")}
              items={todayItems}
              readIds={allReadIds}
              onMarkRead={markRead}
              onDismiss={dismiss}
            />
            <NotificationGroup
              title={t("notifications.earlier", "Earlier")}
              items={earlierItems}
              readIds={allReadIds}
              onMarkRead={markRead}
              onDismiss={dismiss}
            />
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
