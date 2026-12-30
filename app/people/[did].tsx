import { T } from '@/components/ui/T';
import React from 'react';
import { Alert, Pressable, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Copy } from 'lucide-react-native';
import { Header } from '@/components/ui/Header';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { FollowButton } from '@/components/features/feed/FollowButton';
import { useIdifState } from '@/hooks/useIdifState';
import { useMemberProfiles } from '@/hooks/useMemberProfiles';
import { useAuthStore } from '@/store/authStore';
import { useBlockedStore } from '@/store/blockedStore';
import { isBackendLive } from '@/services/backend/config';
import { useToast } from '@/hooks';
import {
  profileDisplayName,
  profileHandle,
} from '@/utils/memberProfile';

/**
 * Public person profile. Live mode reads `social.profile`; the bundled
 * directory is only consulted in mock builds.
 */
export default function PersonProfileScreen(): React.JSX.Element {
  const router = useRouter();
  const { did } = useLocalSearchParams<{ did: string }>();
  const targetDid = typeof did === 'string' ? did : '';
  const state = useIdifState();
  const activeDid = useAuthStore((s) => s.activeDid);
  const isBlocked = useBlockedStore((s) => s.isBlocked(targetDid));
  const block = useBlockedStore((s) => s.block);
  const unblock = useBlockedStore((s) => s.unblock);
  const toast = useToast();

  const profiles = useMemberProfiles(targetDid ? [targetDid] : []);
  const profile = profiles[targetDid];
  const loading = Boolean(targetDid) && isBackendLive && !profile?.loaded;
  const displayName = profileDisplayName(profile, targetDid);
  const handle = profileHandle(profile);
  const role = profile?.role;
  const skills = profile?.skills ?? [];
  const avatarUrl = profile?.avatarUrl;
  const about = profile?.experience || profile?.bio;
  const email = profile?.email;
  const contact = profile?.contact;
  const isSelf = Boolean(targetDid) && targetDid === activeDid;

  const ips = state.ipAssets.filter(
    (asset) => asset.ownerDid === targetDid || asset.authors?.includes(targetDid),
  );
  const projects = state.projects.filter(
    (project) =>
      project.ownerDid === targetDid && project.visibility !== 'private',
  );

  function toggleBlock() {
    if (isBlocked) {
      unblock(targetDid);
      return;
    }
    Alert.alert(
      'Block this person?',
      'Their posts, messages and invites will be hidden on this device.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Block', style: 'destructive', onPress: () => block(targetDid) },
      ],
    );
  }

  return (
    <View className="flex-1 bg-background">
      <Header title="Profile" showBack />
      <ScrollView
        contentContainerStyle={{ padding: 20, paddingBottom: 48 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="items-center">
          <Avatar uri={avatarUrl} name={displayName} size="lg" />
          <Text className="mt-3 text-xl font-semibold text-text" numberOfLines={1}>
            {displayName}
          </Text>
          {handle ? <Text className="mt-1 text-xs text-muted">{handle}</Text> : null}
          {targetDid ? (
            <Pressable
              onPress={async () => {
                await Clipboard.setStringAsync(targetDid);
                toast.show('DID copied', 'success');
              }}
              accessibilityRole="button"
              className="mt-1 flex-row items-center gap-1.5"
            >
              <Text className="text-[11px] text-muted" numberOfLines={1}>
                {targetDid}
              </Text>
              <Copy size={12} color="#A39B8F" />
            </Pressable>
          ) : null}
          {loading ? (
            <Text className="mt-2 text-xs text-muted"><T k="auto.548faadd6e">{"Loading profile…"}</T></Text>
          ) : null}
          <View className="mt-3 flex-row items-center gap-2">
            <FollowButton targetDid={targetDid} />
            {isSelf ? (
              <Button
                label="Edit profile"
                variant="outline"
                size="sm"
                onPress={() => router.push('/(tabs)/profile/edit' as never)}
              />
            ) : null}
            {targetDid !== activeDid ? (
              <Button
                label={isBlocked ? 'Unblock' : 'Block'}
                variant="outline"
                size="sm"
                onPress={toggleBlock}
              />
            ) : null}
          </View>
        </View>

        {isBlocked ? (
          <View className="mt-6 rounded-xl border border-red-800/50 bg-red-950/30 p-4">
            <Text className="text-xs text-red-400"><T k="auto.ddb63748e7">{"You blocked this person. Their content is hidden on this device."}</T></Text>
          </View>
        ) : null}

        {role ? (
          <View className="mt-6">
            <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted"><T k="collaboration.role">{"Role"}</T></Text>
            <Chip label={String(role)} selected />
          </View>
        ) : null}

        {email || contact ? (
          <View className="mt-5">
            <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.4f6829ce8a">{"Contact"}</T></Text>
            {email ? (
              <Text className="text-sm leading-5 text-text">{email}</Text>
            ) : null}
            {contact ? (
              <Text className="mt-1 text-sm leading-5 text-text">{contact}</Text>
            ) : null}
          </View>
        ) : null}

        {skills.length > 0 ? (
          <View className="mt-5">
            <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.e09212c7d3">{"Skills"}</T></Text>
            <View className="flex-row flex-wrap gap-2">
              {skills.map((skill) => (
                <Chip key={skill} label={skill} />
              ))}
            </View>
          </View>
        ) : null}

        {about ? (
          <View className="mt-5">
            <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.5b5aafe6b9">{"Experience"}</T></Text>
            <Text className="text-sm leading-5 text-text">{about}</Text>
          </View>
        ) : null}

        <View className="mt-7">
          <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
            Public claims ({ips.length})
          </Text>
          {ips.length === 0 ? (
            <Text className="text-xs text-muted"><T k="auto.329a033f5e">{"No public IP registrations."}</T></Text>
          ) : (
            ips.slice(0, 8).map((asset) => (
              <Text
                key={asset.ipId}
                className="mb-2 text-sm text-text"
                onPress={() =>
                  router.push({
                    pathname: '/certificate',
                    params: { ipId: asset.ipId },
                  } as never)
                }
              >
                {asset.title}
              </Text>
            ))
          )}
        </View>

        <View className="mt-6">
          <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">
            Public projects ({projects.length})
          </Text>
          {projects.length === 0 ? (
            <Text className="text-xs text-muted"><T k="auto.12f518e035">{"No public projects."}</T></Text>
          ) : (
            projects.slice(0, 8).map((project) => (
              <Text
                key={project.id}
                className="mb-2 text-sm text-text"
                onPress={() =>
                  router.push(`/(tabs)/projects/${project.id}` as never)
                }
              >
                {project.title}
              </Text>
            ))
          )}
        </View>
      </ScrollView>
    </View>
  );
}
