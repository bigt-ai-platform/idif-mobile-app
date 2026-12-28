import React from 'react';
import { Pressable, View } from 'react-native';
import { Bell } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useT } from '@/hooks/useT';
import { useNotifications } from '@/hooks/useNotifications';

interface NotificationBellProps {
  size?: number;
  color?: string;
  strokeWidth?: number;
  hitBox?: number;
  testID?: string;
  dotColor?: string;
  dotBorderColor?: string;
}

/**
 * Header bell that opens the notifications screen and shows a small amber dot
 * whenever the active DID has unread notifications.
 */
export function NotificationBell({
  size = 22,
  color = '#9D8F7A',
  strokeWidth = 1.8,
  hitBox = 44,
  testID = 'notification-bell',
  dotColor = '#FFBB39',
  dotBorderColor = '#14110C',
}: NotificationBellProps): React.JSX.Element {
  const router = useRouter();
  const { t } = useT();
  const { unreadCount } = useNotifications();

  return (
    <Pressable
      onPress={() => router.push('/(tabs)/profile/notifications' as any)}
      accessibilityRole="button"
      accessibilityLabel={t('home.notifications', 'Notifications')}
      testID={testID}
      className="items-center justify-center"
      style={{ width: hitBox, height: hitBox }}
      hitSlop={6}
    >
      <View>
        <Bell size={size} color={color} strokeWidth={strokeWidth} />
        {unreadCount > 0 ? (
          <View
            testID="notification-badge-dot"
            pointerEvents="none"
            style={{
              position: 'absolute',
              top: -2,
              right: -2,
              width: 8,
              height: 8,
              borderRadius: 4,
              backgroundColor: dotColor,
              borderWidth: 1,
              borderColor: dotBorderColor,
            }}
          />
        ) : null}
      </View>
    </Pressable>
  );
}
