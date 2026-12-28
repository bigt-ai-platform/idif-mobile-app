/**
 * Android APK updater.
 *
 * Mirrors the wallet/dai release trains: fetch the channel manifest, compare
 * versionCode, download the signed APK, verify its MD5, then hand a content://
 * URI to the system package installer. Expo Go / iOS / web are no-ops.
 */
import { Platform } from 'react-native';
import * as Application from 'expo-application';
import { File, FileMode, Paths } from 'expo-file-system';
import * as IntentLauncher from 'expo-intent-launcher';
import { UPDATER_ENABLED } from '@/constants/config';
import {
  APP_PACKAGE,
  isUpdateAvailable,
  manifestBases,
  manifestUrl,
  parseManifest,
  retargetManifestUrl,
  type OtaManifest,
} from '@/lib/ota';

export interface CurrentVersion {
  versionName: string;
  versionCode: number;
}

export type UpdateCheck =
  | {
      status: 'available';
      current: CurrentVersion;
      manifest: OtaManifest;
    }
  | {
      status: 'up-to-date';
      current: CurrentVersion;
      manifest: OtaManifest;
    }
  | {
      status: 'unavailable';
      current: CurrentVersion;
      reason: string;
    };

export function getCurrentVersion(): CurrentVersion {
  const versionCode = Number(Application.nativeBuildVersion ?? 0);
  return {
    versionName: Application.nativeApplicationVersion ?? '0.0.0',
    versionCode: Number.isFinite(versionCode) && versionCode > 0 ? versionCode : 0,
  };
}

const MANIFEST_REQUEST_TIMEOUT_MS = 10_000;
const MANIFEST_RETRY_DELAY_MS = 600;

/**
 * A 61 MB APK over a slow mobile link can legitimately take a long time.
 * True stalls are caught by native socket timeouts and retried with Range.
 * For resumable downloads this bounds how long the update may go without
 * adding a single byte: every range request that lands bytes restarts the
 * clock. The whole-file fallback (manifest has no size) uses it as an overall
 * cap.
 */
export const UPDATE_DOWNLOAD_TIMEOUT_MS = 45 * 60_000;
/** Consecutive range requests that add no bytes before the download gives up. */
export const UPDATE_DOWNLOAD_MAX_ATTEMPTS = 6;

const RETRY_DELAY_MS = 800;
const MAX_RETRY_DELAY_MS = 4_000;
const APPEND_CHUNK_BYTES = 1024 * 1024;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Turn fetch/native errors into a readable line. Expo fetch wraps platform
 * errors as `fetch failed: <reason>`; an empty reason must not leak to users
 * as a bare "fetch failed".
 */
export function describeUpdateError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const message = raw.trim();
  const stripped = message.replace(/^fetch failed:\s*/i, '').trim();
  if (stripped && stripped.toLowerCase() !== 'fetch failed') return stripped;

  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message.trim()) return cause.message.trim();
    if (typeof cause === 'string' && cause.trim()) return cause.trim();
  }
  return 'Network request failed. Check your connection and try again.';
}

async function fetchManifestFrom(url: string): Promise<OtaManifest> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('Update check timed out.'));
    }, MANIFEST_REQUEST_TIMEOUT_MS);
  });

  try {
    const res = await Promise.race([
      fetch(url, {
        headers: { accept: 'application/json', 'cache-control': 'no-cache' },
        signal: controller.signal,
      }),
      deadline,
    ]);
    if (!res.ok) throw new Error(`Manifest HTTP ${res.status}`);
    const data = await Promise.race([res.json(), deadline]);
    const manifest = parseManifest(data);
    if (!manifest) throw new Error('Invalid update manifest.');
    return manifest;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Fetch the channel manifest and decide whether a newer APK exists. */
export async function checkForUpdate(channel?: string): Promise<UpdateCheck> {
  const current = getCurrentVersion();
  if (Platform.OS !== 'android') {
    return { status: 'unavailable', current, reason: 'Updates are only available in the Android APK build.' };
  }

  let lastError: unknown = null;
  const bases = manifestBases();
  for (let baseIndex = 0; baseIndex < bases.length; baseIndex++) {
    const base = bases[baseIndex];
    // Retry the configured host once for a transient mobile blip, then try
    // the regional mirror before giving up.
    const attempts = baseIndex === 0 ? 2 : 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const manifest = await fetchManifestFrom(`${manifestUrl(channel, base)}?t=${Date.now()}`);
        const targeted = retargetManifestUrl(manifest, base);
        return isUpdateAvailable(targeted, current.versionCode, APP_PACKAGE)
          ? { status: 'available', current, manifest: targeted }
          : { status: 'up-to-date', current, manifest: targeted };
      } catch (error) {
        lastError = error;
        if (attempt + 1 < attempts) await sleep(MANIFEST_RETRY_DELAY_MS);
      }
    }
  }

  return { status: 'unavailable', current, reason: describeUpdateError(lastError) };
}

export type UpdateProgress = (fraction: number) => void;

function safeDelete(file: File): void {
  try {
    if (file.exists) file.delete();
  } catch {
    // Cleanup is best-effort; the next attempt overwrites the file anyway.
  }
}

function safeSize(file: File): number {
  try {
    return file.exists ? file.size : 0;
  } catch {
    return 0;
  }
}

function downloadTimedOut(): Error {
  return new Error('Update download timed out. Check your connection and try again.');
}

function checksumMatches(file: File, manifest: OtaManifest): boolean {
  if (!manifest.md5) return true;
  try {
    const actual = file.md5;
    return !!actual && actual.toLowerCase() === manifest.md5.toLowerCase();
  } catch {
    return false;
  }
}

function updateFiles(versionCode: number): { final: File; partial: File; chunk: File } {
  const stem = `idif-update-${versionCode}`;
  return {
    final: new File(Paths.cache, `${stem}.apk`),
    partial: new File(Paths.cache, `${stem}.apk.part`),
    chunk: new File(Paths.cache, `${stem}.apk.chunk`),
  };
}

function downloadUrls(manifest: OtaManifest): string[] {
  const urls: string[] = [];
  for (const candidate of [
    manifest.url,
    ...manifestBases().map((base) => retargetManifestUrl(manifest, base).url),
  ]) {
    if (!urls.includes(candidate)) urls.push(candidate);
  }
  return urls;
}

/** Append a downloaded chunk without pulling the whole 61 MB APK into JS. */
function appendChunk(target: File, source: File): void {
  const sourceSize = safeSize(source);
  if (sourceSize <= 0) return;
  if (!target.exists) target.create({ intermediates: true });

  const input = source.open(FileMode.ReadOnly);
  const output = target.open(FileMode.Append);
  try {
    let remaining = sourceSize;
    while (remaining > 0) {
      const bytes = input.readBytes(Math.min(APPEND_CHUNK_BYTES, remaining));
      if (!bytes.length) break;
      output.writeBytes(bytes);
      remaining -= bytes.length;
    }
  } finally {
    input.close();
    output.close();
  }
}

async function downloadRange(
  url: string,
  chunk: File,
  offset: number,
  deadline: number,
  onBytes: (bytesWritten: number, totalBytes: number) => void,
): Promise<number> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw downloadTimedOut();
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), remaining);
  try {
    const file = await File.downloadFileAsync(url, chunk, {
      // The release bucket is public-read; a cache-buster keeps CDNs honest.
      headers: {
        'cache-control': 'no-cache',
        ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}),
      },
      idempotent: true,
      signal: controller.signal,
      onProgress: ({ bytesWritten, totalBytes }) => onBytes(bytesWritten, totalBytes),
    });
    return safeSize(file);
  } finally {
    clearTimeout(timer);
  }
}

async function moveToFinal(source: File, final: File, onProgress?: UpdateProgress): Promise<File> {
  safeDelete(final);
  await source.move(final, { overwrite: true });
  onProgress?.(1);
  return final;
}

async function downloadWholeFile(
  manifest: OtaManifest,
  final: File,
  chunk: File,
  deadline: number,
  onProgress?: UpdateProgress,
): Promise<File> {
  let lastError: unknown = null;
  const urls = downloadUrls(manifest);
  for (let attempt = 1; attempt <= UPDATE_DOWNLOAD_MAX_ATTEMPTS; attempt++) {
    if (Date.now() >= deadline) {
      throw downloadTimedOut();
    }
    safeDelete(chunk);
    let expected = manifest.size && manifest.size > 0 ? manifest.size : 0;
    try {
      const chunkSize = await downloadRange(
        urls[(attempt - 1) % urls.length],
        chunk,
        0,
        deadline,
        (bytesWritten, totalBytes) => {
          if (totalBytes > 0) expected = totalBytes;
          if (expected > 0) onProgress?.(Math.min(1, bytesWritten / expected));
        },
      );
      const size = chunkSize > 0 ? chunkSize : safeSize(chunk);
      if (size <= 0) throw new Error('The update server returned an empty response.');
      if (!checksumMatches(chunk, manifest)) {
        throw new Error('Downloaded update failed its checksum.');
      }
      return await moveToFinal(chunk, final, onProgress);
    } catch (error) {
      lastError = error;
      if (attempt < UPDATE_DOWNLOAD_MAX_ATTEMPTS) {
        await sleep(Math.min(RETRY_DELAY_MS * attempt, MAX_RETRY_DELAY_MS));
      }
    } finally {
      safeDelete(chunk);
    }
  }
  throw new Error(`Could not download the update: ${describeUpdateError(lastError)}`);
}

async function downloadResumableApk(
  manifest: OtaManifest,
  final: File,
  partial: File,
  chunk: File,
  expectedSize: number,
  onProgress?: UpdateProgress,
): Promise<File> {
  // A previously finished APK can be reinstalled without downloading again.
  if (safeSize(final) === expectedSize && checksumMatches(final, manifest)) {
    onProgress?.(1);
    return final;
  }
  safeDelete(final);

  let offset = safeSize(partial);
  if (offset > expectedSize) {
    safeDelete(partial);
    offset = 0;
  } else if (offset === expectedSize && !checksumMatches(partial, manifest)) {
    safeDelete(partial);
    offset = 0;
  }
  if (offset > 0) onProgress?.(Math.min(1, offset / expectedSize));

  let lastError: unknown = null;
  const urls = downloadUrls(manifest);
  // One checksum-triggered full retry covers a server that ignored Range or
  // served a stale partial object.
  for (let restart = 0; restart < 2; restart++) {
    // Only consecutive zero-progress requests consume the retry budget. A link
    // that drops or stalls every few MB still converges as long as each Range
    // request moves the offset forward.
    let failures = 0;
    let deadline = Date.now() + UPDATE_DOWNLOAD_TIMEOUT_MS;

    while (offset < expectedSize) {
      if (Date.now() >= deadline) throw downloadTimedOut();
      const startOffset = offset;
      safeDelete(chunk);
      let highestBytes = 0;
      let received = 0;
      let requestError: unknown = null;
      try {
        const chunkSize = await downloadRange(
          urls[failures % urls.length],
          chunk,
          offset,
          deadline,
          (bytesWritten) => {
            if (bytesWritten > highestBytes) highestBytes = bytesWritten;
            onProgress?.(
              Math.min(1, (offset + Math.min(highestBytes, expectedSize - offset)) / expectedSize),
            );
          },
        );
        received = chunkSize > 0 ? chunkSize : highestBytes;
        if (received <= 0) {
          requestError = new Error('The update server returned an empty response.');
        } else if (offset > 0 && received === expectedSize) {
          // The server ignored Range and sent the whole APK from byte 0.
          safeDelete(partial);
          appendChunk(partial, chunk);
          offset = expectedSize;
        } else if (received <= expectedSize - offset) {
          appendChunk(partial, chunk);
          offset += received;
          if (offset < expectedSize) {
            requestError = new Error(
              'The connection closed before the update finished downloading.',
            );
          }
        } else {
          requestError = new Error('The update server returned an unexpected download size.');
        }
      } catch (error) {
        requestError = error;
        const salvaged = safeSize(chunk);
        if (salvaged > 0) {
          if (offset > 0 && salvaged === expectedSize) {
            safeDelete(partial);
            appendChunk(partial, chunk);
            offset = expectedSize;
          } else if (salvaged <= expectedSize - offset) {
            appendChunk(partial, chunk);
            offset += salvaged;
          }
        }
      } finally {
        safeDelete(chunk);
      }

      if (requestError) lastError = requestError;
      onProgress?.(Math.min(1, offset / expectedSize));

      if (offset > startOffset) {
        // Bytes landed: the connection works, just slowly or unstably.
        failures = 0;
        deadline = Date.now() + UPDATE_DOWNLOAD_TIMEOUT_MS;
        continue;
      }
      failures += 1;
      if (Date.now() >= deadline) throw downloadTimedOut();
      if (failures >= UPDATE_DOWNLOAD_MAX_ATTEMPTS) break;
      await sleep(Math.min(RETRY_DELAY_MS * failures, MAX_RETRY_DELAY_MS));
    }

    if (offset >= expectedSize) {
      if (checksumMatches(partial, manifest)) {
        return await moveToFinal(partial, final, onProgress);
      }
      lastError = new Error('Downloaded update failed its checksum.');
      if (restart === 0) {
        safeDelete(partial);
        offset = 0;
        continue;
      }
      throw lastError;
    }
    if (failures >= UPDATE_DOWNLOAD_MAX_ATTEMPTS) {
      throw new Error(`Could not download the update: ${describeUpdateError(lastError)}`);
    }
    throw downloadTimedOut();
  }

  throw new Error(`Could not download the update: ${describeUpdateError(lastError)}`);
}

async function downloadApk(manifest: OtaManifest, onProgress?: UpdateProgress): Promise<File> {
  const { final, partial, chunk } = updateFiles(manifest.versionCode);
  const expectedSize = manifest.size && manifest.size > 0 ? manifest.size : 0;
  const deadline = Date.now() + UPDATE_DOWNLOAD_TIMEOUT_MS;

  if (expectedSize === 0) {
    return downloadWholeFile(manifest, final, chunk, deadline, onProgress);
  }
  return downloadResumableApk(manifest, final, partial, chunk, expectedSize, onProgress);
}

/**
 * Download and install one update. The APK's own signature is verified by
 * Android at install time; the MD5 check catches a truncated/cached download.
 */
export async function downloadAndInstall(
  manifest: OtaManifest,
  onProgress?: UpdateProgress,
): Promise<void> {
  if (Platform.OS !== 'android') {
    throw new Error('APK installation is only available on Android.');
  }
  if (!UPDATER_ENABLED) {
    throw new Error('This build is distributed through Google Play and cannot install APKs.');
  }

  const file = await downloadApk(manifest, onProgress);
  const contentUri = file.contentUri;
  if (!contentUri) {
    throw new Error('Could not prepare the downloaded update for installation.');
  }

  try {
    await IntentLauncher.startActivityAsync('android.intent.action.VIEW', {
      data: contentUri,
      type: 'application/vnd.android.package-archive',
      // FLAG_GRANT_READ_URI_PERMISSION | FLAG_ACTIVITY_NEW_TASK
      flags: 1 | 0x10000000,
    });
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? `Android could not start the installer: ${error.message}`
        : 'Android could not start the installer. Allow "Install unknown apps" for IDIF and retry.',
    );
  }
}
