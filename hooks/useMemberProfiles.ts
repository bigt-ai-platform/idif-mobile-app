import { useEffect, useMemo, useState } from 'react';
import { isBackendLive } from '@/services/backend/config';
import {
  getCachedMemberProfile,
  loadMemberProfile,
} from '@/services/profileDirectory';
import { useAuthStore } from '@/store/authStore';
import { useLedgerStore } from '@/store/ledgerStore';
import {
  collectLocalProfiles,
  mergeProfiles,
  type MemberProfile,
} from '@/utils/memberProfile';

/**
 * Resolve display names, usernames, avatars and contact details for a list of
 * member DIDs. Live builds read feed-api profiles/handles; mock builds use the
 * local ledger profile records, the signed-in identity and the demo directory.
 */
export function useMemberProfiles(dids: string[]): Record<string, MemberProfile> {
  const key = useMemo(
    () =>
      Array.from(
        new Set(
          dids.filter(
            (did): did is string => typeof did === 'string' && did.length > 0,
          ),
        ),
      )
        .sort()
        .join('|'),
    [dids],
  );
  const ids = useMemo(() => (key ? key.split('|') : []), [key]);

  const activeDid = useAuthStore((s) => s.activeDid);
  const user = useAuthStore((s) => s.user);
  const records = useLedgerStore((s) => s.records);

  const localProfiles = useMemo(
    () =>
      collectLocalProfiles(records, {
        activeDid,
        user,
        includeDemoDirectory: !isBackendLive,
      }),
    [records, activeDid, user],
  );

  const [remoteProfiles, setRemoteProfiles] = useState<
    Record<string, MemberProfile>
  >(() => {
    const initial: Record<string, MemberProfile> = {};
    if (!isBackendLive) return initial;
    for (const did of ids) {
      const cached = getCachedMemberProfile(did);
      if (cached) initial[did] = cached;
    }
    return initial;
  });

  useEffect(() => {
    if (!isBackendLive || ids.length === 0) return;
    let cancelled = false;
    Promise.all(
      ids.map((did) =>
        loadMemberProfile(did).catch(
          (): MemberProfile => ({ did, loaded: true }),
        ),
      ),
    )
      .then((entries) => {
        if (cancelled) return;
        const next: Record<string, MemberProfile> = {};
        for (const entry of entries) next[entry.did] = entry;
        setRemoteProfiles((previous) => ({ ...previous, ...next }));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ids]);

  return useMemo(() => {
    const result: Record<string, MemberProfile> = {};
    for (const did of ids) {
      const local = localProfiles[did];
      const remote = remoteProfiles[did] ?? getCachedMemberProfile(did);
      const merged = mergeProfiles(
        did,
        did === activeDid ? local : undefined,
        remote,
        local,
      );
      merged.loaded = Boolean(merged.loaded || local?.loaded || remote?.loaded);
      result[did] = merged;
    }
    return result;
  }, [ids, localProfiles, remoteProfiles, activeDid]);
}
