/**
 * In-memory cache for member profiles fetched from feed-api.
 *
 * Team/directory screens resolve several DIDs at once; caching avoids
 * re-fetching `/profiles` + `/username` on every tab switch while still
 * refreshing soon after a member updates their profile.
 */
import { getProfile, getUsername } from './backend/api';
import { blobUrl } from './backend/records';
import { isBackendLive } from './backend/config';
import {
  mergeProfiles,
  normalizeUsername,
  type MemberProfile,
} from '@/utils/memberProfile';

const CACHE_TTL_MS = 60_000;
const MISSING_CACHE_TTL_MS = 15_000;

interface CacheEntry {
  profile: MemberProfile;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<MemberProfile>>();

export function getCachedMemberProfile(
  did: string,
  now = Date.now(),
): MemberProfile | undefined {
  const entry = cache.get(did);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(did);
    return undefined;
  }
  return entry.profile;
}

export function cacheMemberProfile(profile: MemberProfile): void {
  if (!profile.did) return;
  const hasData = Boolean(
    profile.displayName ||
      profile.username ||
      profile.avatarCid ||
      profile.avatarUrl ||
      profile.email ||
      profile.contact,
  );
  cache.set(profile.did, {
    profile: { ...profile, loaded: true },
    expiresAt: Date.now() + (hasData ? CACHE_TTL_MS : MISSING_CACHE_TTL_MS),
  });
}

export function invalidateMemberProfile(did: string): void {
  cache.delete(did);
}

export function clearMemberProfileCache(): void {
  cache.clear();
}

async function fetchMemberProfile(did: string): Promise<MemberProfile> {
  if (!isBackendLive) {
    const empty: MemberProfile = { did, loaded: true };
    cacheMemberProfile(empty);
    return empty;
  }
  const [profile, username] = await Promise.all([
    getProfile(did),
    getUsername(did),
  ]);
  const resolved = mergeProfiles(did, {
    did,
    displayName: profile?.displayName?.trim() || undefined,
    username: normalizeUsername(profile?.username ?? username),
    email: profile?.email,
    contact: profile?.contact,
    avatarCid: profile?.avatarCid,
    avatarUrl: profile?.avatarCid ? blobUrl(did, profile.avatarCid) : undefined,
    role: profile?.role,
    skills: profile?.skills,
    experience: profile?.experience,
    interests: profile?.interests,
    loaded: true,
  });
  cacheMemberProfile(resolved);
  return resolved;
}

export function loadMemberProfile(did: string): Promise<MemberProfile> {
  const cached = getCachedMemberProfile(did);
  if (cached) return Promise.resolve(cached);
  const pending = inflight.get(did);
  if (pending) return pending;
  const promise = fetchMemberProfile(did).finally(() => {
    inflight.delete(did);
  });
  inflight.set(did, promise);
  return promise;
}
