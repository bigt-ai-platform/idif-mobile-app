import {
  canCreateCampaign,
  canPublishIdea,
  normalizeProfileRole,
} from '@/utils/roleAccess';
import { useAuthStore } from '@/store/authStore';

describe('profile role workspace access', () => {
  it('normalizes known roles and defaults unknown/legacy values to creator', () => {
    expect(normalizeProfileRole('creator')).toBe('creator');
    expect(normalizeProfileRole('Freelancer')).toBe('freelancer');
    expect(normalizeProfileRole(' INVESTOR ')).toBe('investor');
    expect(normalizeProfileRole('supporter')).toBe('supporter');
    expect(normalizeProfileRole(undefined)).toBe('creator');
    expect(normalizeProfileRole('UI/UX Designer')).toBe('creator');
  });

  it('keeps creator-only features for creator profiles', () => {
    expect(canPublishIdea('creator')).toBe(true);
    expect(canCreateCampaign('creator')).toBe(true);
  });

  it.each(['freelancer', 'investor', 'supporter'])(
    'closes creator-only features for %s profiles',
    (role) => {
      expect(canPublishIdea(role)).toBe(false);
      expect(canCreateCampaign(role)).toBe(false);
    },
  );

  it('reflects a profile role update from the auth store', () => {
    useAuthStore.setState({
      user: {
        id: 'did:key:test-role',
        name: 'Role Tester',
        username: 'role.tester',
        email: 'role@example.com',
        avatarUrl: '',
        bio: '',
        role: 'creator',
        tier: 'FREE',
        walletBalance: 0,
        joinedAt: new Date().toISOString(),
        projectCount: 0,
        collaboratorCount: 0,
      },
    });

    expect(canPublishIdea(useAuthStore.getState().user?.role)).toBe(true);
    useAuthStore.getState().setRole('freelancer');
    expect(useAuthStore.getState().user?.role).toBe('freelancer');
    expect(canPublishIdea(useAuthStore.getState().user?.role)).toBe(false);
    expect(canCreateCampaign(useAuthStore.getState().user?.role)).toBe(false);
  });
});
