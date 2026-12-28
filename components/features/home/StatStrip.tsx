import React from 'react';
import { View, Text, Pressable } from 'react-native';
import { Lightbulb, FolderKanban, ListTodo, Megaphone, HandCoins, Bell } from 'lucide-react-native';
import { DashboardSummary } from '@/types/dashboard';
import { useRouter } from 'expo-router';
import { Colors } from '@/constants/theme';
import { useT } from '@/hooks/useT';
import { useAuthStore } from '@/store/authStore';
import { useNotifications } from '@/hooks/useNotifications';
import { canPublishIdea } from '@/utils/roleAccess';

const items = [
  { key: 'publishedProjects', labelKey: 'home.projects', Icon: FolderKanban, route: '/(tabs)/projects' },
  { key: 'ideas', labelKey: 'home.ideas', Icon: Lightbulb, route: '/(tabs)/publish' },
  { key: 'openTasks', labelKey: 'home.tasks', Icon: ListTodo, route: '/tasks' },
  { key: 'campaigns', labelKey: 'home.campaigns', Icon: Megaphone, route: '/(tabs)/funding' },
  { key: 'investments', labelKey: 'home.investments', Icon: HandCoins, route: '/(tabs)/funding' },
  { key: 'notifications', labelKey: 'home.notifications', Icon: Bell, route: '/(tabs)/profile/notifications' },
] as const;

export function StatStrip({ summary }: { summary?: DashboardSummary }): React.JSX.Element | null {
  const router = useRouter();
  const { t } = useT();
  const role = useAuthStore((s) => s.user?.role);
  const { unreadCount } = useNotifications();
  if (!summary) return null;

  return (
    <View className="flex-row flex-wrap" style={{ gap: 10 }}>
      {items
        .filter((item) => item.key !== 'ideas' || canPublishIdea(role))
        .map(({ key, labelKey, Icon, route }) => {
        const label = t(labelKey, labelKey.split('.').pop());
        return (
        <Pressable
          key={key}
          onPress={() => router.push(route as any)}
          style={{
            width: '31%',
            minWidth: 96,
            paddingVertical: 12,
            paddingHorizontal: 12,
            borderRadius: 12,
            backgroundColor: Colors.surfaceHigh,
          }}
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${summary[key] ?? 0}`}
        >
          <View className="flex-row items-center justify-between" style={{ marginBottom: 6 }}>
            <Text
              numberOfLines={2}
              style={{
                color: Colors.outline,
                fontFamily: 'Inter_500Medium',
                fontSize: 11,
                lineHeight: 14,
                flex: 1,
                minHeight: 28,
              }}
            >
              {label}
            </Text>
            <View>
              <Icon size={14} color={Colors.primary} strokeWidth={2} />
              {key === 'notifications' && unreadCount > 0 ? (
                <View
                  testID="notification-badge-dot"
                  style={{
                    position: 'absolute',
                    top: -3,
                    right: -3,
                    width: 7,
                    height: 7,
                    borderRadius: 3.5,
                    backgroundColor: '#FFBB39',
                  }}
                />
              ) : null}
            </View>
          </View>
          <Text
            style={{
              color: Colors.text,
              fontFamily: 'PlusJakartaSans_600SemiBold',
              fontSize: 22,
              lineHeight: 28,
            }}
          >
            {summary[key] ?? 0}
          </Text>
        </Pressable>
        );
      })}
    </View>
  );
}
