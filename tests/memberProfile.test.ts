import {
  collectLocalProfiles,
  mergeProfiles,
  normalizeTeamRole,
  normalizeUsername,
  profileDisplayName,
  profileHandle,
  summarizeTeamRoles,
} from '@/utils/memberProfile';
import type { SignedRecord } from '@/types/records';

function profileRecord(
  did: string,
  payload: Record<string, unknown>,
  txid: string,
): SignedRecord {
  return {
    type: 'profile',
    from: did,
    to: did,
    ts: '2026-12-01T00:00:00.000Z',
    payload: payload as never,
    sig: 'mock',
    sigScheme: 'mldsa-mock',
    txid,
    status: 'confirmed',
    final: true,
  };
}

describe('member profile helpers', () => {
  it('normalises backend and app role spellings', () => {
    expect(normalizeTeamRole('owner')).toBe('Owner');
    expect(normalizeTeamRole('MAINTAINER')).toBe('Maintainer');
    expect(normalizeTeamRole('viewer')).toBe('Viewer');
    expect(normalizeTeamRole('contributor')).toBe('Contributor');
    expect(normalizeTeamRole(undefined)).toBe('Contributor');
  });

  it('summarises multiple memberships instead of overwriting roles', () => {
    expect(summarizeTeamRoles(['contributor', 'Owner'])).toBe(
      'Owner / Contributor',
    );
    expect(summarizeTeamRoles(['maintainer'])).toBe('Maintainer');
  });

  it('uses the registered display name and username, not a DID suffix', () => {
    const did = 'did:key:z6Mk1234567890';
    const profile = {
      did,
      displayName: 'Ben Iro',
      username: 'ben_iro',
      loaded: true,
    };
    expect(profileDisplayName(profile, did)).toBe('Ben Iro');
    expect(profileHandle(profile)).toBe('@ben_iro');
    expect(normalizeUsername('@Ben_Iro')).toBe('Ben_Iro');
  });

  it('falls back to username before the key-derived label', () => {
    const did = 'did:key:z6Mk1234567890';
    expect(profileDisplayName({ did, username: 'ben_iro' }, did)).toBe(
      '@ben_iro',
    );
    expect(profileDisplayName(undefined, did)).toBe('IDIF member 567890');
  });

  it('collects local profile records, account identity, and demo people', () => {
    const did = 'did:idif:ben-iro';
    const selfDid = 'did:idif:neelesh-chaudhary';
    const records = [
      profileRecord(
        did,
        {
          displayName: 'Ben Iro',
          role: 'freelancer',
          skills: ['CAD Modelling'],
        },
        'tx-ben',
      ),
      profileRecord(
        selfDid,
        { displayName: 'Neelesh Chaudhary' },
        'tx-neelesh',
      ),
    ];

    const profiles = collectLocalProfiles(records, {
      activeDid: selfDid,
      user: {
        id: selfDid,
        name: 'Neelesh Chaudhary',
        username: 'neelesh',
        email: 'neelesh@idif.io',
        avatarUrl: '',
        bio: 'Designer',
        role: 'creator',
        tier: 'PRO',
        walletBalance: 0,
        joinedAt: '2026-01-01T00:00:00.000Z',
        projectCount: 0,
        collaboratorCount: 0,
      },
      includeDemoDirectory: true,
    });

    expect(profiles[did]?.displayName).toBe('Ben Iro');
    expect(profiles[did]?.username).toBe('ben');
    expect(profiles[selfDid]?.username).toBe('neelesh');
    expect(profiles[selfDid]?.email).toBe('neelesh@idif.io');
  });

  it('merges profile sources preferring the first available value', () => {
    const did = 'did:key:z6Mk1234567890';
    const merged = mergeProfiles(
      did,
      { did, displayName: 'Local Name', username: undefined, loaded: true },
      { did, displayName: 'Remote Name', username: 'remote_handle', loaded: true },
    );
    expect(merged.displayName).toBe('Local Name');
    expect(merged.username).toBe('remote_handle');
    expect(merged.loaded).toBe(true);
  });
});
