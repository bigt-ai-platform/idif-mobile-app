import { executeSearch, type SearchResults, type PersonSearchResult } from '@/utils/search';
import { useLedgerStore } from '@/store/ledgerStore';
import { buildState } from '@/domain/projectors';
import { useAuthStore } from '@/store/authStore';
import { isBackendLive } from './backend/config';
import { searchUsers } from './backend/api';
import { blobUrl } from './backend/records';
import { summarizeTeamRoles } from '@/utils/memberProfile';

export const searchService = {
  async query(queryString: string): Promise<SearchResults> {
    // Mock latency is limited to non-live builds.
    if (!isBackendLive) {
      await new Promise((r) => setTimeout(r, 60));
    }

    const records = useLedgerStore.getState().records;
    const state = buildState(records);
    const activeDid = useAuthStore.getState().activeDid;
    const local = executeSearch(queryString, state, activeDid);
    if (isBackendLive) {
      // The bundled directory is demo-only; live people come from feed-api.
      local.people = [];
    }

    if (!isBackendLive || !queryString.trim()) return local;

    try {
      const users = await searchUsers(queryString, activeDid, 20);
      const rolesByDid = new Map<string, string[]>();
      const addRole = (did: string, role: string) => {
        if (!did || !role) return;
        const list = rolesByDid.get(did) ?? [];
        list.push(role);
        rolesByDid.set(did, list);
      };
      for (const member of state.members) addRole(member.did, member.role);
      for (const project of state.projects) {
        addRole(project.ownerDid, 'Owner');
      }
      const people: PersonSearchResult[] = users.map((user) => ({
        did: user.did,
        name:
          user.displayName ||
          (user.username ? `@${user.username.replace(/^@/, '')}` : user.did),
        handle: user.username
          ? `@${user.username.replace(/^@/, '')}`
          : `@${user.did.slice(-8)}`,
        role: summarizeTeamRoles(rolesByDid.get(user.did) ?? []),
        skills: [],
        avatarUrl: user.avatarCid
          ? blobUrl(user.did, user.avatarCid)
          : undefined,
      }));
      const seen = new Set(local.people.map((person) => person.did));
      for (const person of people) {
        if (!seen.has(person.did)) {
          seen.add(person.did);
          local.people.push(person);
        }
      }
    } catch {
      // The local projection results are still useful if feed-api is down.
    }

    return local;
  },
};
