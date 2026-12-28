import { useEffect, useMemo, useRef } from 'react';
import { useLedgerStore } from '@/store/ledgerStore';
import { buildState } from '@/domain/projectors';
import { toLegacyProjects } from '@/domain/projectAdapter';
import { isBackendLive } from '@/services/backend/config';
import { syncBackendState } from '@/services/backend/sync';

export function useProject(id: string) {
  const records = useLedgerStore((s) => s.records);
  const project = useMemo(
    () => toLegacyProjects(buildState(records), records).find((p) => p.id === id) ?? null,
    [id, records],
  );
  const fetchedFor = useRef<string | null>(null);

  useEffect(() => {
    // Refresh when the project screen mounts so a collaborator who accepted an
    // invitation on another device appears in the roster without a restart.
    // Cold links also get their first fetch here.
    if (!isBackendLive || fetchedFor.current === id) return;
    fetchedFor.current = id;
    void syncBackendState().catch((error) => console.warn('backend sync failed', error));
  }, [id]);

  return { project, loading: false, error: project ? null : 'Project not found.' };
}
