import { buildState } from '@/domain/projectors';
import type { ChainStatus, PayloadMap, RecordType, SignedRecord } from '@/types/records';
import {
  normalizeNotificationRoute,
  resolveNotificationRoute,
  shouldShowInviteActions,
} from '@/components/features/notifications/notificationRouting';

const OWNER = 'did:key:z6Mkowner';
const INVITEE = 'did:key:z6Mkinvitee';
const GROUP_ID = 'a'.repeat(64);
const PROJECT_TXID = '1'.repeat(64);
const PENDING_TXID = '2'.repeat(64);
const ACCEPTED_TXID = '3'.repeat(64);

function record<T extends RecordType>(
  type: T,
  from: string,
  to: string,
  payload: PayloadMap[T],
  txid: string,
  ts: string,
  status: ChainStatus = 'confirmed',
): SignedRecord<T> {
  return {
    type,
    from,
    to,
    payload,
    sig: `mock:${txid}`,
    sigScheme: 'mldsa-mock',
    txid,
    ts,
    status,
    final: status === 'confirmed',
  };
}

describe('invite acceptance notifications', () => {
  const records: SignedRecord[] = [
    record(
      'project',
      OWNER,
      GROUP_ID,
      {
        groupId: GROUP_ID,
        title: 'AquaLoop',
        stage: 'prototype',
        visibility: 'private',
      },
      PROJECT_TXID,
      '2026-12-20T10:00:00.000Z',
    ),
    record(
      'group-invite',
      OWNER,
      INVITEE,
      {
        groupId: GROUP_ID,
        inviteeDid: INVITEE,
        role: 'Contributor',
        status: 'pending',
      },
      PENDING_TXID,
      '2026-12-21T10:00:00.000Z',
    ),
    record(
      'group-invite',
      INVITEE,
      INVITEE,
      {
        groupId: GROUP_ID,
        inviteeDid: INVITEE,
        role: 'Contributor',
        status: 'accepted',
      },
      ACCEPTED_TXID,
      '2026-12-22T10:00:00.000Z',
    ),
  ];

  it('notifies the inviter when a collaborator accepts and adds them as a member', () => {
    const state = buildState(records);
    const accepted = state.notifications.find(
      (n) => n.forDid === OWNER && n.type === 'member-joined',
    );
    expect(accepted).toBeDefined();
    expect(accepted?.title).toBe('Invitation accepted');
    expect(accepted?.body).toContain('AquaLoop');
    expect(accepted?.body).toContain('Contributor');
    expect(accepted?.targetRoute).toBe(`/(tabs)/projects/${GROUP_ID}/team`);
    expect(accepted?.ts).toBe('2026-12-22T10:00:00.000Z');
    expect(
      state.members.some((m) => m.groupId === GROUP_ID && m.did === INVITEE),
    ).toBe(true);
  });

  it('routes a pending invitation to the invite accept screen', () => {
    const state = buildState(records);
    const invitation = state.notifications.find(
      (n) => n.forDid === INVITEE && n.type === 'invitation',
    );
    expect(invitation?.targetRoute).toBe(`/join/${GROUP_ID}`);
    expect(invitation?.inviteStatus).toBe('pending');
    expect(invitation && shouldShowInviteActions(invitation)).toBe(true);
    expect(invitation && resolveNotificationRoute(invitation)).toBe(
      `/join/${GROUP_ID}`,
    );
  });
});

describe('notification routing', () => {
  it('rewrites legacy funding routes to the campaign detail screen', () => {
    expect(normalizeNotificationRoute(`/funding/${'c'.repeat(32)}`)).toBe(
      `/funding/campaign/${'c'.repeat(32)}`,
    );
    expect(normalizeNotificationRoute('/funding/create')).toBe('/funding/create');
    expect(normalizeNotificationRoute('/funding/campaign/abc')).toBe(
      '/funding/campaign/abc',
    );
  });

  it('routes member-joined notifications to the project team tab', () => {
    expect(
      resolveNotificationRoute({
        id: 'n1',
        title: 'Invitation accepted',
        type: 'member-joined',
        groupId: GROUP_ID,
      }),
    ).toBe(`/(tabs)/projects/${GROUP_ID}/team`);
  });

  it('does not show accept actions for invitations without a project or already accepted', () => {
    expect(
      shouldShowInviteActions({ id: 'n1', title: 'Invite', type: 'invitation' }),
    ).toBe(false);
    expect(
      shouldShowInviteActions({
        id: 'n2',
        title: 'Invite',
        type: 'invitation',
        groupId: GROUP_ID,
        inviteStatus: 'accepted',
      }),
    ).toBe(false);
  });
});
