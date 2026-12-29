/**
 * Pure helpers for the Secure Workspace screen.
 *
 * Kept free of React Native imports so they can be unit-tested and reused by
 * both live and mock projections.
 */

export interface WorkspaceProjectLike {
  id: string;
  title: string;
  ownerDid: string;
  groupId?: string;
}

export interface WorkspaceMembershipLike {
  groupId: string;
  did: string;
}

export interface WorkspaceNote {
  senderDid: string;
  senderName: string;
  senderRole: string;
  message: string;
  timestamp: string;
  /** Optimistic note that has not been confirmed by the group feed yet. */
  pending?: boolean;
}

/** Projects the active DID owns or has joined via an accepted invitation. */
export function listWorkspaceProjects<T extends WorkspaceProjectLike>(
  projects: readonly T[],
  members: readonly WorkspaceMembershipLike[],
  activeDid?: string,
): T[] {
  if (!activeDid) return [];
  const joinedGroups = new Set(
    members
      .filter((member) => member.did === activeDid)
      .map((member) => member.groupId),
  );
  const seen = new Set<string>();
  return projects.filter((project) => {
    const isOwner = project.ownerDid === activeDid;
    const isMember =
      joinedGroups.has(project.groupId ?? '') || joinedGroups.has(project.id);
    if (!isOwner && !isMember) return false;
    if (seen.has(project.id)) return false;
    seen.add(project.id);
    return true;
  });
}

/** Pick the requested workspace project, falling back to the first one. */
export function selectWorkspaceProject<T extends WorkspaceProjectLike>(
  projects: readonly T[],
  requestedId?: string | null,
): T | undefined {
  const requested = typeof requestedId === 'string' ? requestedId.trim() : '';
  if (requested) {
    const exact = projects.find(
      (project) => project.id === requested || project.groupId === requested,
    );
    if (exact) return exact;
  }
  return projects[0];
}

const PENDING_NOTE_TTL_MS = 2 * 60 * 1000;

/**
 * Merge freshly loaded server notes with optimistic notes the sender just
 * posted. A pending note stays visible until the group feed returns it (or it
 * ages out), so an indexer delay never looks like a lost message.
 */
export function mergeWorkspaceNotes(
  server: readonly WorkspaceNote[],
  pending: readonly WorkspaceNote[],
  now = Date.now(),
): WorkspaceNote[] {
  const remaining = pending.filter((note) => {
    const age = now - Date.parse(note.timestamp);
    if (!Number.isFinite(age) || age > PENDING_NOTE_TTL_MS) return false;
    return !server.some(
      (row) =>
        row.senderDid === note.senderDid &&
        row.message === note.message &&
        Math.abs(Date.parse(row.timestamp) - Date.parse(note.timestamp)) <
          PENDING_NOTE_TTL_MS,
    );
  });
  return [...server, ...remaining];
}
