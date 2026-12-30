import type { SignedRecord, TeamRole } from '@/types/records';
import type { User } from '@/types';
import { PERSON_DIRECTORY } from '@/data/demoProfiles';

/**
 * User-facing member profile data resolved from the account's public profile,
 * the device identity, or (mock/demo builds only) the bundled directory.
 */
export interface MemberProfile {
  did: string;
  displayName?: string;
  username?: string;
  email?: string;
  contact?: string;
  avatarUrl?: string;
  avatarCid?: string;
  role?: string;
  skills?: string[];
  experience?: string;
  interests?: string[];
  bio?: string;
  /** True once the profile has been fetched or settled from local data. */
  loaded?: boolean;
}

/** Strip a leading @ and surrounding whitespace from a handle. */
export function normalizeUsername(value?: string | null): string | undefined {
  if (!value) return undefined;
  const cleaned = String(value).trim().replace(/^@+/, '');
  return cleaned || undefined;
}

/** `@handle` when a username is known. */
export function profileHandle(profile?: MemberProfile | null): string | undefined {
  const username = normalizeUsername(profile?.username);
  return username ? `@${username}` : undefined;
}

/**
 * Friendly display label for a member. Prefers the registered account name,
 * then the username, and only falls back to a key-derived label when the
 * account has not published any profile data yet.
 */
export function profileDisplayName(
  profile: MemberProfile | null | undefined,
  did: string,
): string {
  const name = profile?.displayName?.trim();
  if (name) return name;
  const username = normalizeUsername(profile?.username);
  if (username) return `@${username}`;
  return did ? `IDIF member ${did.slice(-6)}` : 'IDIF member';
}

/** Normalise the role spellings stored by the backend and the app. */
export function normalizeTeamRole(role?: string | null): TeamRole {
  const value = (role ?? '').trim().toLowerCase();
  if (value === 'owner' || value === 'admin') return 'Owner';
  if (value === 'maintainer' || value === 'editor') return 'Maintainer';
  if (value === 'viewer' || value === 'guest') return 'Viewer';
  return 'Contributor';
}

export function isLeadTeamRole(role?: string | null): boolean {
  const normalized = normalizeTeamRole(role);
  return normalized === 'Owner' || normalized === 'Maintainer';
}

const TEAM_ROLE_ORDER: TeamRole[] = [
  'Owner',
  'Maintainer',
  'Contributor',
  'Viewer',
];

/** Summarise every role a person holds, e.g. `Owner / Contributor`. */
export function summarizeTeamRoles(roles: Iterable<string>): string {
  const normalized = new Set<TeamRole>();
  for (const role of roles) {
    if (!role) continue;
    normalized.add(normalizeTeamRole(role));
  }
  return TEAM_ROLE_ORDER.filter((role) => normalized.has(role)).join(' / ');
}

function firstNonEmpty<T>(values: Array<T | undefined | null>): T | undefined {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && !value.trim()) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    return value;
  }
  return undefined;
}

/** Merge profile sources, preferring earlier (more authoritative) values. */
export function mergeProfiles(
  did: string,
  ...sources: Array<MemberProfile | undefined | null>
): MemberProfile {
  const merged: MemberProfile = { did };
  const fields: Array<keyof Omit<MemberProfile, 'did' | 'loaded'>> = [
    'displayName',
    'username',
    'email',
    'contact',
    'avatarUrl',
    'avatarCid',
    'role',
    'skills',
    'experience',
    'interests',
    'bio',
  ];
  for (const field of fields) {
    const value = firstNonEmpty(
      sources.map((source) => (source ? source[field] : undefined)),
    ) as never;
    if (value !== undefined) merged[field] = value;
  }
  merged.loaded = sources.some((source) => source?.loaded);
  return merged;
}

export interface LocalProfileOptions {
  activeDid?: string;
  user?: User | null;
  /** Mock/demo builds only: include PERSON_DIRECTORY fixtures. */
  includeDemoDirectory?: boolean;
}

/**
 * Extract profiles available on-device: anchored `social.profile` records,
 * the signed-in account's identity fields, and demo directory fixtures when
 * running against the mock ledger.
 */
export function collectLocalProfiles(
  records: SignedRecord[],
  options: LocalProfileOptions = {},
): Record<string, MemberProfile> {
  const profiles: Record<string, MemberProfile> = {};

  if (options.includeDemoDirectory) {
    for (const person of PERSON_DIRECTORY) {
      profiles[person.did] = {
        did: person.did,
        displayName: person.name,
        username: normalizeUsername(person.handle),
        role: person.role,
        skills: person.skills,
        loaded: true,
      };
    }
  }

  for (const record of records) {
    if (record.type !== 'profile' || record.status === 'rejected') continue;
    const did = record.from;
    if (!did) continue;
    const payload = record.payload as {
      displayName?: string;
      handle?: string;
      avatarUrl?: string;
      avatarCid?: string;
      role?: string;
      skills?: string[];
      experience?: string;
      interests?: string[];
      contact?: string;
      email?: string;
    };
    const previous = profiles[did];
    profiles[did] = mergeProfiles(
      did,
      {
        did,
        displayName: payload.displayName,
        username: normalizeUsername(payload.handle),
        email: payload.email,
        contact: payload.contact,
        avatarUrl: payload.avatarUrl,
        avatarCid: payload.avatarCid,
        role: payload.role,
        skills: payload.skills,
        experience: payload.experience,
        interests: payload.interests,
        loaded: true,
      },
      previous,
    );
  }

  if (options.activeDid && options.user) {
    const user = options.user;
    const previous = profiles[options.activeDid];
    profiles[options.activeDid] = mergeProfiles(
      options.activeDid,
      {
        did: options.activeDid,
        displayName: user.name,
        username: normalizeUsername(user.username),
        email: user.email,
        contact: user.contact,
        avatarUrl: user.avatarUrl,
        avatarCid: user.avatarCid,
        role: user.role,
        bio: user.bio,
        loaded: true,
      },
      previous,
    );
  }

  return profiles;
}

/** Profile-role data for the signed-in account when no live fetch is possible. */
export function profileFromUser(did: string, user?: User | null): MemberProfile | undefined {
  if (!user) return undefined;
  return {
    did,
    displayName: user.name,
    username: normalizeUsername(user.username),
    email: user.email,
    contact: user.contact,
    avatarUrl: user.avatarUrl,
    avatarCid: user.avatarCid,
    role: user.role,
    bio: user.bio,
    loaded: true,
  };
}
