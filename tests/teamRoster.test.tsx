import React from 'react';
import { render, screen } from '@testing-library/react-native';

const mockPush = jest.fn();
const mockGroupId = 'g'.repeat(64);
const OWNER = 'did:key:z6MkOwner1234';
const BEN = 'did:key:z6MkBen5678';
const KAI = 'did:key:z6MkKai9012';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  usePathname: () => '/projects/p1',
}));

jest.mock('@/components/ui/T', () => ({
  T: ({ children }: { children?: React.ReactNode }) =>
    require('react').createElement(require('react').Fragment, null, children),
}));

jest.mock('lucide-react-native', () => ({
  Plus: () => null,
  ChevronRight: () => null,
}));

jest.mock('@/components/ui/Avatar', () => ({
  Avatar: () => null,
}));

jest.mock('@/components/ui/RoleBadge', () => ({
  RoleBadge: ({ role }: { role?: string }) =>
    require('react').createElement('Text', null, role),
}));

jest.mock('@/components/features/matching/SuggestedPeopleSection', () => ({
  SuggestedPeopleSection: () => null,
}));

jest.mock('@/hooks', () => ({
  useToast: () => ({ show: jest.fn() }),
}));

jest.mock('@/hooks/useT', () => ({
  useT: () => ({ t: (_key: string, fallback: string) => fallback }),
}));

jest.mock('@/hooks/useMemberProfiles', () => ({
  useMemberProfiles: () => ({
    [OWNER]: {
      did: OWNER,
      displayName: 'Ada Okoye',
      username: 'ada',
      loaded: true,
    },
    [BEN]: {
      did: BEN,
      displayName: 'Ben Iro',
      username: 'ben_iro',
      loaded: true,
    },
    [KAI]: {
      did: KAI,
      displayName: 'Kai Western',
      username: 'kai',
      loaded: true,
    },
  }),
}));

jest.mock('@/hooks/useIdifState', () => ({
  useIdifState: () => ({
    projects: [
      {
        id: 'p1',
        groupId: mockGroupId,
        ownerDid: OWNER,
        title: 'AquaLoop',
        visibility: 'private',
        validated: false,
        stage: 'prototype',
        txid: 'tx-project',
      },
    ],
    members: [
      { groupId: mockGroupId, did: BEN, role: 'Contributor' },
      { groupId: mockGroupId, did: KAI, role: 'Maintainer' },
    ],
    worklogs: [],
    applications: [],
    payouts: [],
  }),
}));

jest.mock('@/store/authStore', () => {
  const useAuthStore = Object.assign(
    (selector: (state: { activeDid: string }) => unknown) =>
      selector({ activeDid: OWNER }),
    {
      getState: () => ({ activeDid: OWNER, walletLocked: false }),
    },
  );
  return { useAuthStore };
});

jest.mock('@/services/chainService', () => ({
  chainService: { anchor: jest.fn() },
}));

jest.mock('@/services/backend/config', () => ({ isBackendLive: false }));
jest.mock('@/services/backend/api', () => ({
  chainTransactionStatus: jest.fn(),
}));

import { TeamTabContent } from '@/components/features/projects/TeamTabContent';

describe('TeamTabContent roster', () => {
  it('shows real member names, usernames and each invited role', () => {
    render(<TeamTabContent projectId="p1" />);

    expect(screen.getByText('Team & Governance')).toBeTruthy();
    expect(screen.getByText('Ada Okoye')).toBeTruthy();
    expect(screen.getByText('Ben Iro')).toBeTruthy();
    expect(screen.getByText('Kai Western')).toBeTruthy();
    expect(screen.getByText('@ben_iro • Active member')).toBeTruthy();
    expect(screen.getByText('@kai • Active member')).toBeTruthy();

    // Owner is added once, and invited members keep their real roles.
    expect(screen.getAllByText('Owner').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Contributor').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Maintainer').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/^Member [0-9a-f]{4}$/i)).toBeNull();
  });
});
