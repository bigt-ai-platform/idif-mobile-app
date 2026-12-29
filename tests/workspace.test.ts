import { buildState } from '@/domain/projectors';
import type { ChainStatus, PayloadMap, RecordType, SignedRecord } from '@/types/records';
import {
  listWorkspaceProjects,
  mergeWorkspaceNotes,
  selectWorkspaceProject,
} from '@/utils/workspace';

const OWNER = 'did:key:z6Mkowner';
const MEMBER = 'did:key:z6Mkmember';
const OTHER = 'did:key:z6Mkother';
const GROUP_ID = 'b'.repeat(64);
const PROJECT_TXID = '4'.repeat(64);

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

describe('secure workspace helpers', () => {
  const projects = [
    { id: GROUP_ID, title: 'AquaLoop', ownerDid: OWNER, groupId: GROUP_ID },
    { id: 'proj-2', title: 'SolarCube', ownerDid: OWNER, groupId: 'proj-2' },
    { id: 'proj-3', title: 'Other project', ownerDid: OTHER, groupId: 'proj-3' },
  ];

  it('lists only projects the active DID owns or joined', () => {
    const members = [
      { groupId: GROUP_ID, did: MEMBER },
      { groupId: 'proj-3', did: OTHER },
    ];
    expect(
      listWorkspaceProjects(projects, members, MEMBER).map((p) => p.title),
    ).toEqual(['AquaLoop']);
    expect(
      listWorkspaceProjects(projects, members, OWNER).map((p) => p.title),
    ).toEqual(['AquaLoop', 'SolarCube']);
  });

  it('resolves a requested project by id or group id', () => {
    expect(selectWorkspaceProject(projects, 'proj-2')?.title).toBe('SolarCube');
    expect(selectWorkspaceProject(projects, GROUP_ID)?.title).toBe('AquaLoop');
    expect(selectWorkspaceProject(projects, 'missing')?.title).toBe('AquaLoop');
  });

  it('keeps an optimistic note until the group feed returns it', () => {
    const now = Date.parse('2026-12-29T12:00:00.000Z');
    const pending = {
      senderDid: MEMBER,
      senderName: 'You',
      senderRole: 'Member',
      message: 'Spec draft uploaded',
      timestamp: '2026-12-29T11:59:55.000Z',
      pending: true,
    };
    const stale = {
      ...pending,
      message: 'Old pending note',
      timestamp: '2026-12-29T11:50:00.000Z',
    };
    const beforeServer = mergeWorkspaceNotes([], [pending, stale], now);
    expect(beforeServer.map((note) => note.message)).toEqual([
      'Spec draft uploaded',
    ]);

    const server = [
      {
        senderDid: MEMBER,
        senderName: MEMBER.slice(0, 18),
        senderRole: 'Member',
        message: 'Spec draft uploaded',
        timestamp: '2026-12-29T11:59:56.000Z',
      },
    ];
    expect(mergeWorkspaceNotes(server, [pending], now)).toHaveLength(1);
  });
});

describe('workspace worklog notifications', () => {
  it('notifies the project owner when a collaborator seals a session', () => {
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
        'worklog',
        MEMBER,
        GROUP_ID,
        {
          projectId: GROUP_ID,
          hours: 1.5,
          desc: 'Workspace session recorded',
          periodStart: '2026-12-29T10:00:00.000Z',
          periodEnd: '2026-12-29T11:30:00.000Z',
          status: 'submitted',
          memberDid: MEMBER,
        },
        '5'.repeat(64),
        '2026-12-29T11:30:00.000Z',
      ),
    ];

    const state = buildState(records);
    const notice = state.notifications.find(
      (n) => n.forDid === OWNER && n.type === 'worklog',
    );
    expect(notice).toBeDefined();
    expect(notice?.body).toContain('AquaLoop');
    expect(notice?.body).toContain('1.50 h');
    expect(notice?.targetRoute).toBe(`/(tabs)/projects/${GROUP_ID}/team`);
  });
});
