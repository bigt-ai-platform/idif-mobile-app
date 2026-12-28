import { T } from '@/components/ui/T';
import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter, useLocalSearchParams, usePathname } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { ChevronLeft } from 'lucide-react-native';
import { RoleBadge } from '@/components/ui/RoleBadge';
import { chainService } from '@/services/chainService';
import { isValidDidKey } from '@/services/backend/did';
import { isBackendLive } from '@/services/backend/config';
import { useIdifState } from '@/hooks/useIdifState';
import { useAuthStore } from '@/store/authStore';
import { useToast } from '@/hooks';
import type { TeamRole } from '@/types/records';

const ROLES: TeamRole[] = ['Owner', 'Maintainer', 'Contributor', 'Viewer'];
type LookupType = 'did' | 'username' | 'email';

const ROLE_DESCRIPTIONS: Record<TeamRole, string> = {
  Owner: 'Full control over the project and its settings',
  Maintainer: 'Can merge, manage branches and team access',
  Contributor: 'Can push commits and open work items',
  Viewer: 'Read-only access to files and discussions',
};

/** Turn the backend's terse rejection reasons into something a user can act on. */
function describeInviteError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'WALLET_LOCKED') {
    return 'Unlock your wallet to send an invitation.';
  }
  if (message === 'only project leads may invite') {
    return 'Only the project owner or a maintainer can invite collaborators.';
  }
  if (message === 'unknown project') {
    return 'This project is not on the ledger yet. Reopen the project and try again.';
  }
  if (message.includes('invitee did') || message.includes('did:key')) {
    return 'That is not a valid collaborator DID. Ask them to copy it from Profile → Your DID.';
  }
  if (message.includes('invalid invite role')) {
    return 'Choose a valid access role and try again.';
  }
  if (message.includes('invite task description')) {
    return 'The scope note is too long. Keep it under 500 characters.';
  }
  return message || 'Could not send the invitation.';
}

interface InviteCollaboratorScreenProps {
  /** Invite code carried by the public /join/<code> app link. */
  inviteCode?: string;
}

export default function InviteCollaboratorScreen({
  inviteCode,
}: InviteCollaboratorScreenProps = {}): React.JSX.Element {
  const router = useRouter();
  const pathname = usePathname();
  const toast = useToast();
  const params = useLocalSearchParams<{
    returnTo?: string;
    projectId?: string;
    prefillDid?: string;
  }>();
  const activeDid = useAuthStore((s) => s.activeDid);
  const state = useIdifState();

  // Resolve the real on-chain group id. The route param may be a project id
  // (group id in live mode), the public invite code, or the app's label; never
  // anchor to a placeholder.
  const requestedProject = params.projectId ?? inviteCode ?? '';
  const project =
    state.projects.find(
      (entry) =>
        entry.id === requestedProject || entry.groupId === requestedProject,
    ) ?? state.projects.find((entry) => entry.ownerDid === activeDid);
  const groupId =
    project?.groupId ??
    (/^[0-9a-f]{64}$/.test(requestedProject) ? requestedProject : '');

  // Live invites are addressed to a wallet DID; username/email lookup only
  // exists in the local mock ledger.
  const [idType, setIdType] = useState<LookupType>(() =>
    isBackendLive ? 'did' : 'username',
  );
  const [identifier, setIdentifier] = useState(() =>
    typeof params.prefillDid === 'string' ? params.prefillDid : '',
  );
  const [selectedRole, setSelectedRole] = useState<TeamRole>('Contributor');
  const [taskDesc, setTaskDesc] = useState('');
  const [busy, setBusy] = useState(false);

  const handleBack = () => {
    if (params.returnTo) {
      router.replace(params.returnTo as never);
    } else if (params.projectId) {
      router.replace(`/(tabs)/projects/${params.projectId}` as never);
    } else if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)/projects' as never);
    }
  };

  const handleSendInvite = async () => {
    // DIDs never contain whitespace; strip what a paste or keyboard may add.
    const rawIdentifier = identifier.replace(/\s+/g, '');
    if (!rawIdentifier) {
      toast.show(
        isBackendLive
          ? 'Enter the collaborator’s DID (did:key:…).'
          : 'Please enter a collaborator identifier.',
        'error',
      );
      return;
    }
    if (!groupId) {
      toast.show(
        'Open this screen from a project (Invite Member) so it can target the project group.',
        'error',
      );
      return;
    }
    if (idType === 'email' && !isBackendLive && !rawIdentifier.includes('@')) {
      toast.show('Please enter a valid email address.', 'error');
      return;
    }

    let inviteeDid = rawIdentifier.replace(/^["'<]+|["'>]+$/g, '');
    if (!inviteeDid.startsWith('did:')) {
      if (isBackendLive) {
        toast.show(
          'Enter the collaborator’s did:key. They can copy it from Profile → Your DID.',
          'error',
        );
        return;
      }
      inviteeDid =
        idType === 'email'
          ? `did:idif:${inviteeDid.replace(/[@.]/g, '-')}`
          : `did:idif:${inviteeDid.replace('@', '')}`;
    }
    if (isBackendLive && !isValidDidKey(inviteeDid)) {
      toast.show(
        'That is not a valid did:key. Ask the collaborator to copy it from Profile → Your DID.',
        'error',
      );
      return;
    }
    if (useAuthStore.getState().walletLocked) {
      const returnTo = pathname || '/profile';
      router.push(
        `/wallet-locked?returnTo=${encodeURIComponent(returnTo)}` as never,
      );
      return;
    }

    setBusy(true);
    try {
      await chainService.anchor(
        'group-invite',
        {
          groupId,
          inviteeDid,
          role: selectedRole,
          status: 'pending',
          taskDescription: taskDesc.trim(),
        },
        { from: activeDid, to: groupId }
      );
      toast.show(
        isBackendLive
          ? 'Invitation sent. Ask your collaborator to open IDIF to accept it.'
          : 'Invitation anchored to ledger.',
        'success',
      );
      handleBack();
    } catch (e) {
      if (e instanceof Error && e.message === 'WALLET_LOCKED') {
        const returnTo = pathname || '/profile';
        router.push(
          `/wallet-locked?returnTo=${encodeURIComponent(returnTo)}` as never,
        );
        return;
      }
      toast.show(describeInviteError(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handlePaste = async () => {
    try {
      const text = await Clipboard.getStringAsync();
      if (text) setIdentifier(text.replace(/\s+/g, '').replace(/^["'<]+|["'>]+$/g, ''));
    } catch {
      // Clipboard access can be denied; the user can still type the DID.
    }
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: '#14110C' }} edges={['top', 'left', 'right']}>
      <StatusBar barStyle="light-content" backgroundColor="#14110C" />

      {/* Header */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: 14,
          borderBottomWidth: 1,
          borderBottomColor: '#28231C',
        }}
      >
        <TouchableOpacity
          onPress={handleBack}
          hitSlop={12}
          style={{
            width: 38,
            height: 38,
            borderRadius: 12,
            backgroundColor: '#25211B',
            alignItems: 'center',
            justifyContent: 'center',
            borderWidth: 1,
            borderColor: '#35302A',
          }}
        >
          <ChevronLeft size={22} color="#FFFFFF" />
        </TouchableOpacity>

        <View style={{ alignItems: 'center', gap: 2 }}>
          <Text style={{ fontFamily: 'PlusJakartaSans_700Bold', fontSize: 16, color: '#FFFFFF' }}><T k="collaboration.invite">{"Invite Collaborator"}</T></Text>
          <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 11, color: '#A39B8F' }}>
            {project?.title ?? 'Project workspace'}
          </Text>
        </View>

        {/* Spacer */}
        <View style={{ width: 38 }} />
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1 }}
      >
        <ScrollView
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingTop: 24,
            paddingBottom: 48,
            gap: 24,
          }}
        >
          {/* Page intro */}
          <View style={{ gap: 6 }}>
            <Text style={{ fontFamily: 'PlusJakartaSans_700Bold', fontSize: 22, color: '#FFFFFF' }}><T k="auto.b06f7d1e2d">{"Add a team member"}</T></Text>
            <Text
              style={{
                fontFamily: 'Inter_400Regular',
                fontSize: 14,
                color: '#A39B8F',
                lineHeight: 21,
              }}
            ><T k="auto.241a3fca81">{"Send a signed invitation. They'll be anchored to the project ledger upon acceptance."}</T></Text>
          </View>

          {/* Identity Type Toggle (mock mode only; live invites resolve by DID) */}
          {!isBackendLive && (
            <View style={{ gap: 10 }}>
              <Text
                style={{
                  fontFamily: 'Inter_600SemiBold',
                  fontSize: 12,
                  color: '#A39B8F',
                  textTransform: 'uppercase',
                  letterSpacing: 1,
                }}
              ><T k="auto.0b27480613">{"Lookup by"}</T></Text>

              <View
                style={{
                  flexDirection: 'row',
                  backgroundColor: '#1E1B16',
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: '#35302A',
                  padding: 4,
                  gap: 4,
                }}
              >
                {(['username', 'email'] as const).map((type) => {
                  const isActive = idType === type;
                  return (
                    <TouchableOpacity
                      key={type}
                      onPress={() => {
                        setIdType(type);
                        setIdentifier('');
                      }}
                      activeOpacity={0.75}
                      style={{
                        flex: 1,
                        paddingVertical: 9,
                        borderRadius: 9,
                        alignItems: 'center',
                        backgroundColor: isActive ? '#E0A01B' : 'transparent',
                      }}
                    >
                      <Text
                        style={{
                          fontFamily: 'Inter_600SemiBold',
                          fontSize: 13,
                          color: isActive ? '#14110C' : '#A39B8F',
                        }}
                      >
                        {type === 'username' ? 'Username' : 'Email'}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* Identifier Input */}
          <View style={{ gap: 8 }}>
            <Text
              style={{
                fontFamily: 'Inter_600SemiBold',
                fontSize: 12,
                color: '#A39B8F',
                textTransform: 'uppercase',
                letterSpacing: 1,
              }}
            >
              {isBackendLive ? (
                <T k="auto.6e4547eecf">{"Collaborator DID"}</T>
              ) : idType === 'username' ? (
                'Username or DID'
              ) : (
                'Email address'
              )}
            </Text>

            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                backgroundColor: '#1E1B16',
                borderRadius: 12,
                borderWidth: 1,
                borderColor: '#35302A',
                paddingHorizontal: 14,
              }}
            >
              <TextInput
                value={identifier}
                onChangeText={setIdentifier}
                placeholder={
                  isBackendLive
                    ? 'did:key:z6Mk…'
                    : idType === 'username'
                    ? '@username   or   did:idif:...'
                    : 'colleague@company.com'
                }
                placeholderTextColor="#5C5449"
                keyboardType={idType === 'email' ? 'email-address' : 'default'}
                autoCapitalize="none"
                autoCorrect={false}
                style={{
                  flex: 1,
                  paddingVertical: 14,
                  fontSize: 15,
                  fontFamily: 'Inter_400Regular',
                  color: '#FFFFFF',
                }}
              />
              {isBackendLive && (
                <TouchableOpacity
                  onPress={handlePaste}
                  accessibilityRole="button"
                  hitSlop={8}
                  style={{ paddingVertical: 10, paddingLeft: 10 }}
                >
                  <Text
                    style={{
                      fontFamily: 'Inter_600SemiBold',
                      fontSize: 12,
                      color: '#E0A01B',
                    }}
                  ><T k="auto.db2483000d">{"Paste"}</T></Text>
                </TouchableOpacity>
              )}
            </View>

            {isBackendLive && (
              <Text
                style={{
                  fontFamily: 'Inter_400Regular',
                  fontSize: 12,
                  color: '#A39B8F',
                  paddingHorizontal: 2,
                  lineHeight: 17,
                }}
              ><T k="auto.f8d482f2ce">{"Your collaborator can copy their DID from Profile → Your DID."}</T></Text>
            )}

            {idType === 'email' && (
              <Text
                style={{
                  fontFamily: 'Inter_400Regular',
                  fontSize: 12,
                  color: '#A39B8F',
                  paddingHorizontal: 2,
                }}
              ><T k="auto.abd0c6ce4d">{"An invitation link will be sent to this address."}</T></Text>
            )}
          </View>

          {/* Role Selection */}
          <View style={{ gap: 10 }}>
            <Text
              style={{
                fontFamily: 'Inter_600SemiBold',
                fontSize: 12,
                color: '#A39B8F',
                textTransform: 'uppercase',
                letterSpacing: 1,
              }}
            ><T k="auto.4aa8cb5b3d">{"Access role"}</T></Text>

            <View style={{ gap: 8 }}>
              {ROLES.map((role) => {
                const isSelected = selectedRole === role;
                return (
                  <TouchableOpacity
                    key={role}
                    onPress={() => setSelectedRole(role)}
                    activeOpacity={0.75}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      backgroundColor: isSelected ? '#25211B' : '#1E1B16',
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: isSelected ? '#E0A01B' : '#35302A',
                      paddingHorizontal: 14,
                      paddingVertical: 13,
                    }}
                  >
                    <View style={{ gap: 4, flex: 1, marginRight: 12 }}>
                      <RoleBadge role={role} size="sm" />
                      <Text
                        style={{
                          fontFamily: 'Inter_400Regular',
                          fontSize: 12,
                          color: '#A39B8F',
                          lineHeight: 17,
                        }}
                      >
                        {ROLE_DESCRIPTIONS[role]}
                      </Text>
                    </View>

                    {/* Radio indicator */}
                    <View
                      style={{
                        width: 18,
                        height: 18,
                        borderRadius: 9,
                        borderWidth: 2,
                        borderColor: isSelected ? '#E0A01B' : '#35302A',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {isSelected && (
                        <View
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: 4,
                            backgroundColor: '#E0A01B',
                          }}
                        />
                      )}
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          {/* Scope / Note */}
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text
                style={{
                  fontFamily: 'Inter_600SemiBold',
                  fontSize: 12,
                  color: '#A39B8F',
                  textTransform: 'uppercase',
                  letterSpacing: 1,
                }}
              ><T k="auto.2fb66c4d30">{"Scope note"}</T></Text>
              <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 11, color: '#5C5449' }}><T k="auto.0c6c4102d4">{"Optional"}</T></Text>
            </View>

            <View
              style={{
                backgroundColor: '#1E1B16',
                borderRadius: 12,
                borderWidth: 1,
                borderColor: '#35302A',
                paddingHorizontal: 14,
              }}
            >
              <TextInput
                value={taskDesc}
                onChangeText={setTaskDesc}
                multiline
                numberOfLines={4}
                textAlignVertical="top"
                placeholder="Describe their deliverables or access scope..."
                placeholderTextColor="#5C5449"
                style={{
                  paddingVertical: 13,
                  fontSize: 14,
                  fontFamily: 'Inter_400Regular',
                  color: '#FFFFFF',
                  lineHeight: 21,
                  minHeight: 90,
                }}
              />
            </View>
          </View>

          {/* Send Button */}
          <TouchableOpacity
            onPress={handleSendInvite}
            disabled={busy}
            activeOpacity={0.8}
            style={{
              backgroundColor: busy ? '#35302A' : '#E0A01B',
              paddingVertical: 15,
              borderRadius: 12,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text
              style={{
                fontFamily: 'PlusJakartaSans_700Bold',
                fontSize: 15,
                color: busy ? '#A39B8F' : '#14110C',
              }}
            >
              {busy ? 'Anchoring to ledger…' : 'Send Invitation'}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
