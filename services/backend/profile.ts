/**
 * Public profile publishing (`social.profile` + `social.username`).
 *
 * The device identity stores the account name/email/handle locally; other
 * members only see what has been anchored to the social graph. These helpers
 * keep the public profile in sync with the local identity without blocking the
 * rest of the app when the indexer is unavailable.
 */
import { getIdentity, type IdentityProfile } from './identity';
import { getProfile, getUsername } from './api';
import { buildSocialRecord, postSignedRecord } from './records';

/** On-chain handle rules (dai `social.username` records). */
export const HANDLE_RE = /^[a-z][a-z0-9_]{2,31}$/;

export function normalizeHandle(value?: string | null): string | undefined {
  if (!value) return undefined;
  const handle = String(value).trim().replace(/^@+/, '').toLowerCase();
  return handle || undefined;
}

export function isValidHandle(value?: string | null): boolean {
  const handle = normalizeHandle(value);
  return Boolean(handle && HANDLE_RE.test(handle));
}

export interface PublicProfileInput {
  displayName?: string;
  username?: string;
  email?: string;
  contact?: string;
  avatarCid?: string;
  role?: string;
  skills?: string[];
  experience?: string;
  interests?: string[];
  bio?: string;
  /** Anchor the profile record even when values are unchanged. */
  force?: boolean;
}

export interface PublicProfileResult {
  profileAnchored: boolean;
  usernameAnchored: boolean;
}

/**
 * Anchor the public profile and handle. Failures are reported instead of
 * thrown so a profile edit still succeeds locally when the chain is down.
 */
export async function publishPublicProfile(
  input: PublicProfileInput,
): Promise<PublicProfileResult> {
  const identity = await getIdentity();
  if (!identity) return { profileAnchored: false, usernameAnchored: false };
  return publishPublicProfileFor(identity, input);
}

/** Claim the device identity's `@handle` on-chain when it is available. */
export async function claimUsername(value: string): Promise<boolean> {
  const identity = await getIdentity();
  const handle = normalizeHandle(value);
  if (!identity || !handle || !HANDLE_RE.test(handle)) return false;
  try {
    const current = await getUsername(identity.did);
    if (current === handle) return true;
    await postSignedRecord({
      type: 'social.username',
      from: identity.did,
      to: handle,
      ts: Date.now(),
    });
    return true;
  } catch (error) {
    // Another DID may own the handle.
    console.warn('username anchor failed', error);
    return false;
  }
}

export async function publishPublicProfileFor(
  identity: { did: string; profile: IdentityProfile },
  input: PublicProfileInput,
): Promise<PublicProfileResult> {
  const did = identity.did;
  const result: PublicProfileResult = {
    profileAnchored: false,
    usernameAnchored: false,
  };

  const displayName = input.displayName ?? identity.profile.name;
  const hasProfileField =
    Boolean(displayName?.trim()) ||
    input.avatarCid !== undefined ||
    Boolean(input.role) ||
    Boolean(input.skills?.length) ||
    Boolean(input.experience) ||
    Boolean(input.interests?.length);
  if (hasProfileField) {
    try {
      const payload = {
        displayName: displayName?.trim() || identity.profile.name,
        avatarCid: input.avatarCid,
        role: input.role ?? identity.profile.role,
        skills: input.skills,
        experience: input.experience ?? input.bio ?? identity.profile.bio,
        interests: input.interests,
        handle: normalizeHandle(input.username ?? identity.profile.handle),
        email: input.email ?? identity.profile.email,
        contact: input.contact ?? identity.profile.contact,
      };
      await postSignedRecord(
        buildSocialRecord('profile', payload as never, did, did),
      );
      result.profileAnchored = true;
    } catch (error) {
      console.warn('profile anchor failed', error);
    }
  }

  const handle = normalizeHandle(input.username ?? identity.profile.handle);
  if (handle && HANDLE_RE.test(handle)) {
    try {
      const current = input.force ? null : await getUsername(did);
      if (current !== handle) {
        await postSignedRecord({
          type: 'social.username',
          from: did,
          to: handle,
          ts: Date.now(),
        });
        result.usernameAnchored = true;
      }
    } catch (error) {
      // Another DID may own the handle; keep the profile save working.
      console.warn('username anchor failed', error);
    }
  }

  return result;
}

let ensureInFlight: Promise<void> | null = null;

/**
 * Publish the device identity's public profile/handle if the social graph is
 * missing them. Safe to call repeatedly; the first call owns the work.
 */
export function ensurePublicProfilePublished(): Promise<void> {
  if (ensureInFlight) return ensureInFlight;
  ensureInFlight = (async () => {
    const identity = await getIdentity();
    if (!identity) return;
    const [profile, username] = await Promise.all([
      getProfile(identity.did),
      getUsername(identity.did),
    ]);
    const handle = normalizeHandle(identity.profile.handle);
    const missingName =
      !profile?.displayName?.trim() && Boolean(identity.profile.name?.trim());
    const missingAvatar =
      Boolean(identity.profile.avatarCid) &&
      profile?.avatarCid !== identity.profile.avatarCid;
    const missingUsername =
      Boolean(handle && HANDLE_RE.test(handle)) && !username;
    if (!missingName && !missingAvatar && !missingUsername) return;
    await publishPublicProfileFor(identity, {
      displayName: identity.profile.name,
      username: handle,
      avatarCid: missingAvatar ? identity.profile.avatarCid : undefined,
      role: identity.profile.role,
      bio: identity.profile.bio,
      force: missingAvatar,
    });
  })().finally(() => {
    ensureInFlight = null;
  });
  return ensureInFlight;
}
