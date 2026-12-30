const mockGetProfile = jest.fn();
const mockGetUsername = jest.fn();

jest.mock('@/services/backend/config', () => ({ isBackendLive: true }));
jest.mock('@/services/backend/api', () => ({
  getProfile: (...args: unknown[]) => mockGetProfile(...args),
  getUsername: (...args: unknown[]) => mockGetUsername(...args),
}));
jest.mock('@/services/backend/records', () => ({
  blobUrl: (did: string, cid: string) =>
    `https://gateway/files?did=${encodeURIComponent(did)}&cid=${cid}`,
}));

import {
  cacheMemberProfile,
  clearMemberProfileCache,
  getCachedMemberProfile,
  loadMemberProfile,
} from '@/services/profileDirectory';

describe('profileDirectory', () => {
  beforeEach(() => {
    clearMemberProfileCache();
    mockGetProfile.mockReset();
    mockGetUsername.mockReset();
  });

  it('resolves display name, username and avatar for a DID', async () => {
    const did = 'did:key:z6MkBen';
    mockGetProfile.mockResolvedValue({
      did,
      displayName: 'Ben Iro',
      avatarCid: 'a'.repeat(64),
      skills: ['CAD'],
    });
    mockGetUsername.mockResolvedValue('ben_iro');

    const profile = await loadMemberProfile(did);
    expect(profile.displayName).toBe('Ben Iro');
    expect(profile.username).toBe('ben_iro');
    expect(profile.avatarUrl).toContain(`did=${encodeURIComponent(did)}`);
    expect(getCachedMemberProfile(did)?.username).toBe('ben_iro');
    expect(mockGetProfile).toHaveBeenCalledTimes(1);
  });

  it('uses the cached profile on subsequent loads', async () => {
    const did = 'did:key:z6MkCached';
    cacheMemberProfile({ did, displayName: 'Cached Member', username: 'cached' });
    const profile = await loadMemberProfile(did);
    expect(profile.displayName).toBe('Cached Member');
    expect(mockGetProfile).not.toHaveBeenCalled();
    expect(mockGetUsername).not.toHaveBeenCalled();
  });

  it('resolves an empty profile when the account has no public name or handle', async () => {
    const did = 'did:key:z6MkUnknown';
    mockGetProfile.mockResolvedValue(null);
    mockGetUsername.mockResolvedValue(null);
    const profile = await loadMemberProfile(did);
    expect(profile.loaded).toBe(true);
    expect(profile.displayName).toBeUndefined();
    expect(getCachedMemberProfile(did)?.loaded).toBe(true);
  });
});
