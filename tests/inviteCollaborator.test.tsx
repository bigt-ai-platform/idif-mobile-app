import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockShow = jest.fn();
const mockAnchor = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockGetStringAsync = jest.fn();

const mockGroupId = 'a'.repeat(64);
const INVITEE_DID = 'did:key:z6MkfAkiDA24gGMXSSTeFXijNtzSTaRoUkW5E1WpmTsQZBKg';

let mockParams: Record<string, string> = {};
let mockWalletLocked = false;

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => mockParams,
  usePathname: () => '/projects/test',
}));

jest.mock('expo-clipboard', () => ({
  getStringAsync: (...args: unknown[]) => mockGetStringAsync(...args),
  setStringAsync: jest.fn(),
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children?: React.ReactNode }) =>
    children ?? null,
}));

jest.mock('@/components/ui/T', () => ({
  T: ({ children }: { children?: React.ReactNode }) =>
    require('react').createElement(require('react').Fragment, null, children),
}));

jest.mock('@/components/ui/RoleBadge', () => ({ RoleBadge: () => null }));

jest.mock('lucide-react-native', () => ({ ChevronLeft: () => null }));

jest.mock('@/hooks', () => ({
  useToast: () => ({ show: (...args: unknown[]) => mockShow(...args) }),
}));

jest.mock('@/hooks/useIdifState', () => ({
  useIdifState: () => ({
    projects: [
      {
        id: mockGroupId,
        groupId: mockGroupId,
        ownerDid: 'did:key:z6Mkowner',
        title: 'Test project',
      },
    ],
  }),
}));

jest.mock('@/services/backend/config', () => ({ isBackendLive: true }));

jest.mock('@/services/chainService', () => ({
  chainService: { anchor: (...args: unknown[]) => mockAnchor(...args) },
}));

jest.mock('@/store/authStore', () => {
  const useAuthStore = Object.assign(
    (selector: (state: { activeDid: string }) => unknown) =>
      selector({ activeDid: 'did:key:z6Mkowner' }),
    {
      getState: () => ({
        activeDid: 'did:key:z6Mkowner',
        walletLocked: mockWalletLocked,
      }),
    },
  );
  return { useAuthStore };
});

// Imported after the mocks so the NativeWind JSX transform cannot hoist ahead of
// the jest.mock factories.
import InviteCollaboratorScreen from '@/components/features/projects/InviteCollaboratorScreen';

describe('InviteCollaboratorScreen (live mode)', () => {
  beforeEach(() => {
    mockShow.mockReset();
    mockAnchor.mockReset();
    mockAnchor.mockResolvedValue({ txid: 'tx', status: 'pending' });
    mockPush.mockReset();
    mockReplace.mockReset();
    mockBack.mockReset();
    mockGetStringAsync.mockReset();
    mockGetStringAsync.mockResolvedValue('');
    mockParams = { projectId: mockGroupId };
    mockWalletLocked = false;
  });

  it('asks for the collaborator DID and hides the username/email lookup', () => {
    render(<InviteCollaboratorScreen />);
    expect(screen.getByText('Collaborator DID')).toBeTruthy();
    expect(screen.queryByText('Lookup by')).toBeNull();
  });

  it('prefills the DID passed by the match list and sends the invitation', async () => {
    mockParams = { projectId: mockGroupId, prefillDid: INVITEE_DID };
    render(<InviteCollaboratorScreen />);

    expect(screen.getByDisplayValue(INVITEE_DID)).toBeTruthy();
    fireEvent.press(screen.getByText('Send Invitation'));

    await waitFor(() => expect(mockAnchor).toHaveBeenCalledTimes(1));
    expect(mockAnchor).toHaveBeenCalledWith(
      'group-invite',
      expect.objectContaining({
        groupId: mockGroupId,
        inviteeDid: INVITEE_DID,
        role: 'Contributor',
        status: 'pending',
      }),
      { from: 'did:key:z6Mkowner', to: mockGroupId },
    );
    expect(mockShow).toHaveBeenCalledWith(
      expect.stringContaining('Invitation sent'),
      'success',
    );
  });

  it('rejects a plain username in live mode without calling the backend', async () => {
    render(<InviteCollaboratorScreen />);
    fireEvent.changeText(screen.getByPlaceholderText('did:key:z6Mk…'), 'ben');
    fireEvent.press(screen.getByText('Send Invitation'));

    expect(mockAnchor).not.toHaveBeenCalled();
    expect(mockShow).toHaveBeenCalledWith(
      expect.stringContaining('did:key'),
      'error',
    );
  });

  it('opens the wallet unlock screen when the wallet is locked', () => {
    mockWalletLocked = true;
    mockParams = { projectId: mockGroupId, prefillDid: INVITEE_DID };
    render(<InviteCollaboratorScreen />);
    fireEvent.press(screen.getByText('Send Invitation'));

    expect(mockAnchor).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith(
      `/wallet-locked?returnTo=${encodeURIComponent('/projects/test')}`,
    );
  });

  it('turns a backend rejection into an actionable message', async () => {
    mockAnchor.mockRejectedValueOnce(new Error('only project leads may invite'));
    mockParams = { projectId: mockGroupId, prefillDid: INVITEE_DID };
    render(<InviteCollaboratorScreen />);
    fireEvent.press(screen.getByText('Send Invitation'));

    await waitFor(() =>
      expect(mockShow).toHaveBeenCalledWith(
        expect.stringContaining('project owner'),
        'error',
      ),
    );
  });
});
