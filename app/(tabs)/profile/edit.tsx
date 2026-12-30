import { T } from '@/components/ui/T';
import React, { useState } from 'react';
import {
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { usePathname, useRouter } from 'expo-router';
import { Screen } from '@/components/ui/Screen';
import { Header } from '@/components/ui/Header';
import { Button } from '@/components/ui/Button';
import { Avatar } from '@/components/ui/Avatar';
import { RoleSelector } from '@/components/features/profile/RoleSelector';
import { useAuthStore } from '@/store/authStore';
import { useToast } from '@/hooks';
import { chainService } from '@/services/chainService';
import { updateIdentityProfile } from '@/services/backend/identity';
import {
  claimUsername,
  isValidHandle,
  normalizeHandle,
} from '@/services/backend/profile';
import { isBackendLive } from '@/services/backend/config';
import { blobUrl, uploadBlob } from '@/services/backend/records';
import { readFileBytes } from '@/services/fileDigest';
import { cacheMemberProfile } from '@/services/profileDirectory';
import type { Role } from '@/types/user';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Edit the self-asserted profile (`social.profile` + `social.username`). The
 * record is immutable; this anchors a newer one that the feed profile
 * projection uses so teammates see the updated name, handle and avatar.
 */
export default function EditProfileScreen(): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const user = useAuthStore((s) => s.user);
  const activeDid = useAuthStore((s) => s.activeDid);
  const setRole = useAuthStore((s) => s.setRole);
  const toast = useToast();

  const [name, setName] = useState(user?.name ?? '');
  const [username, setUsername] = useState(user?.username ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [contact, setContact] = useState(user?.contact ?? '');
  const [role, setSelectedRole] = useState<Role>(
    (user?.role as Role | undefined) ?? 'creator',
  );
  const [skills, setSkills] = useState('');
  const [experience, setExperience] = useState(user?.bio ?? '');
  const [interests, setInterests] = useState('');
  const [avatarUrl, setAvatarUrl] = useState(user?.avatarUrl ?? '');
  const [avatarCid, setAvatarCid] = useState(user?.avatarCid ?? '');
  const [avatarMime, setAvatarMime] = useState('image/jpeg');
  const [avatarChanged, setAvatarChanged] = useState(false);
  const [busy, setBusy] = useState(false);

  async function pickAvatar() {
    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        toast.show('Photo access is needed to choose a profile picture.', 'error');
        return;
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });
      if (result.canceled || !result.assets?.[0]?.uri) return;
      const asset = result.assets[0];
      setAvatarUrl(asset.uri);
      setAvatarMime(asset.mimeType || 'image/jpeg');
      setAvatarCid('');
      setAvatarChanged(true);
    } catch {
      toast.show('Could not open your photo library.', 'error');
    }
  }

  function removeAvatar() {
    setAvatarUrl('');
    setAvatarCid('');
    setAvatarChanged(true);
  }

  async function save() {
    if (!name.trim() || busy) return;
    if (useAuthStore.getState().walletLocked) {
      const returnTo = pathname || '/profile/edit';
      router.push(
        `/wallet-locked?returnTo=${encodeURIComponent(returnTo)}` as never,
      );
      return;
    }

    const nextHandle = normalizeHandle(username);
    const previousHandle = normalizeHandle(user?.username);
    if (!nextHandle) {
      toast.show('Enter a username.', 'error');
      return;
    }
    if (nextHandle !== previousHandle && !isValidHandle(nextHandle)) {
      toast.show(
        'Username must start with a letter and use 3-32 lowercase letters, numbers or underscores.',
        'error',
      );
      return;
    }
    const nextEmail = email.trim();
    if (nextEmail && !EMAIL_RE.test(nextEmail)) {
      toast.show('Enter a valid email address.', 'error');
      return;
    }

    setBusy(true);
    try {
      let nextAvatarCid = avatarCid;
      let nextAvatarUrl = avatarUrl;
      if (isBackendLive && avatarChanged) {
        if (!avatarUrl) {
          nextAvatarCid = '';
          nextAvatarUrl = '';
        } else {
          const bytes = await readFileBytes(avatarUrl);
          const uploaded = await uploadBlob(activeDid, bytes, avatarMime);
          nextAvatarCid = uploaded.cid;
          nextAvatarUrl = blobUrl(activeDid, uploaded.cid);
        }
      }

      const nextSkills = skills
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, 20);
      const nextInterests = interests
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, 20);
      const nextExperience = experience.trim();

      await chainService.anchor(
        'profile',
        {
          displayName: name.trim(),
          handle: nextHandle,
          email: nextEmail || undefined,
          contact: contact.trim() || undefined,
          role,
          skills: nextSkills,
          experience: nextExperience || undefined,
          interests: nextInterests,
          avatarCid:
            isBackendLive && nextAvatarCid ? nextAvatarCid : undefined,
          avatarUrl: nextAvatarUrl || undefined,
        },
        { from: activeDid, to: activeDid },
      );

      let usernamePublished = true;
      if (isBackendLive && nextHandle !== previousHandle) {
        usernamePublished = await claimUsername(nextHandle);
      }

      await updateIdentityProfile({
        name: name.trim(),
        handle: nextHandle,
        email: nextEmail || undefined,
        contact: contact.trim() || undefined,
        role,
        bio: nextExperience || undefined,
        avatarCid: isBackendLive
          ? nextAvatarCid || undefined
          : avatarCid || undefined,
        avatarUrl: nextAvatarUrl || undefined,
      });
      setRole(role);
      useAuthStore.setState((state) => ({
        user: state.user
          ? {
              ...state.user,
              name: name.trim(),
              username: nextHandle,
              email: nextEmail,
              contact: contact.trim(),
              avatarUrl: nextAvatarUrl,
              avatarCid: nextAvatarCid || undefined,
              bio: nextExperience,
              role,
            }
          : state.user,
      }));
      cacheMemberProfile({
        did: activeDid,
        displayName: name.trim(),
        username: nextHandle,
        email: nextEmail || undefined,
        contact: contact.trim() || undefined,
        avatarCid: nextAvatarCid || undefined,
        avatarUrl: nextAvatarUrl || undefined,
        role,
        skills: nextSkills,
        experience: nextExperience || undefined,
        interests: nextInterests,
        loaded: true,
      });
      toast.show(
        isBackendLive && nextHandle !== previousHandle && !usernamePublished
          ? 'Profile saved, but the username could not be claimed (it may be in use).'
          : 'Profile saved and published to your team.',
        'success',
      );
    } catch (error) {
      if (error instanceof Error && error.message === 'WALLET_LOCKED') {
        const returnTo = pathname || '/profile/edit';
        router.push(
          `/wallet-locked?returnTo=${encodeURIComponent(returnTo)}` as never,
        );
        return;
      }
      toast.show(
        error instanceof Error
          ? error.message
          : 'Could not update the profile.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen padded={false}>
      <Header title="Edit profile" showBack />
      <ScrollView
        contentContainerStyle={{ padding: 20, paddingBottom: 150, gap: 16 }}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View className="flex-row items-center gap-4 rounded-2xl border border-border/60 bg-surface p-4">
          <Avatar uri={avatarUrl || undefined} name={name || 'Member'} size="lg" />
          <View className="flex-1 gap-2">
            <Text className="text-xs font-semibold uppercase tracking-wider text-muted">
              <T k="auto.2fd2f0a0c6">{"Profile picture"}</T>
            </Text>
            <View className="flex-row items-center gap-3">
              <Pressable
                onPress={() => void pickAvatar()}
                className="rounded-xl border border-border/60 bg-background px-3 py-2"
              >
                <Text className="text-xs font-semibold text-text">
                  <T k="auto.6ebf1bb8e7">{"Choose photo"}</T>
                </Text>
              </Pressable>
              {avatarUrl ? (
                <Pressable onPress={removeAvatar} hitSlop={6}>
                  <Text className="text-xs font-medium text-red-400">
                    <T k="auto.d5bc9d32b5">{"Remove"}</T>
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>

        <View>
          <Text className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.c7874aaa0f">{"Display name"}</T></Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder="Your name"
            placeholderTextColor="#78716C"
            testID="profile-name-input"
            className="rounded-xl border border-border/60 bg-surface p-3 text-sm text-text"
          />
        </View>

        <View>
          <Text className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.7b0b6a1e22">{"Username"}</T></Text>
          <TextInput
            value={username}
            onChangeText={setUsername}
            placeholder="your_handle"
            autoCapitalize="none"
            autoCorrect={false}
            placeholderTextColor="#78716C"
            testID="profile-username-input"
            className="rounded-xl border border-border/60 bg-surface p-3 text-sm text-text"
          />
          <Text className="mt-1 text-[11px] leading-4 text-muted"><T k="auto.675b70ccb2">{"Public handle shown on your records and shared projects. Your wallet key stays private."}</T></Text>
        </View>

        <View>
          <Text className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.a2a4e4b6fb">{"Email"}</T></Text>
          <TextInput
            value={email}
            onChangeText={setEmail}
            placeholder="you@example.com"
            autoCapitalize="none"
            keyboardType="email-address"
            placeholderTextColor="#78716C"
            testID="profile-email-input"
            className="rounded-xl border border-border/60 bg-surface p-3 text-sm text-text"
          />
        </View>

        <View>
          <Text className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.4f6829ce8a">{"Contact"}</T></Text>
          <TextInput
            value={contact}
            onChangeText={setContact}
            placeholder="Website, Telegram, or other contact details"
            placeholderTextColor="#78716C"
            testID="profile-contact-input"
            className="rounded-xl border border-border/60 bg-surface p-3 text-sm text-text"
          />
        </View>

        <View>
          <Text className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted"><T k="collaboration.role">{"Role"}</T></Text>
          <RoleSelector value={role} onChange={setSelectedRole} />
        </View>

        <View>
          <Text className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.eb5d72e180">{"Skills (comma separated)"}</T></Text>
          <TextInput
            value={skills}
            onChangeText={setSkills}
            placeholder="CAD, thermodynamics, IP law"
            placeholderTextColor="#78716C"
            testID="profile-skills-input"
            className="rounded-xl border border-border/60 bg-surface p-3 text-sm text-text"
          />
        </View>

        <View>
          <Text className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.5b5aafe6b9">{"Experience"}</T></Text>
          <TextInput
            value={experience}
            onChangeText={setExperience}
            multiline
            placeholder="A short public bio"
            placeholderTextColor="#78716C"
            className="min-h-[100px] rounded-xl border border-border/60 bg-surface p-3 text-sm text-text"
            textAlignVertical="top"
          />
        </View>

        <View>
          <Text className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted"><T k="auto.e3daa08966">{"Interests (comma separated)"}</T></Text>
          <TextInput
            value={interests}
            onChangeText={setInterests}
            placeholder="clean tech, hardware, open science"
            placeholderTextColor="#78716C"
            className="rounded-xl border border-border/60 bg-surface p-3 text-sm text-text"
          />
        </View>

        <Text className="text-xs text-muted"><T k="auto.b9a26a8ed5">{"Changes are signed by your device key and may take a moment to appear in the public profile projection."}</T></Text>

        <Button
          label={busy ? 'Saving…' : 'Save profile'}
          onPress={() => void save()}
          disabled={!name.trim() || busy}
          fullWidth
          testID="profile-save-btn"
        />
      </ScrollView>
    </Screen>
  );
}
