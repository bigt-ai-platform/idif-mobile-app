/**
 * APK OTA manifest (same contract as ../wallet and ../dai).
 *
 * `deploy.apk.sh` publishes `idif-<channel>-release-latest.json` next to the
 * APK. The app compares the manifest versionCode with its installed build and,
 * when newer, downloads and installs the APK through the Android package
 * installer. Pure helpers live here so they are unit-testable.
 */

export interface OtaManifest {
  versionName: string;
  versionCode: number;
  url: string;
  sha256?: string;
  md5?: string;
  size?: number;
  mandatory?: boolean;
  notes?: string;
  package?: string;
  publishedAt?: string;
}

export const OTA_BASE =
  process.env.EXPO_PUBLIC_OTA_BASE?.replace(/\/+$/, '') ||
  'https://s3.bigt.ai/apps/idif/apk';

/**
 * Same public object prefix served from the regional S3 hostnames. A mobile
 * carrier or local DNS resolver can fail one hostname while the other works.
 */
export const OTA_MIRROR_BASES = [
  'https://s3.bigt.ai/apps/idif/apk',
  'https://s3-eu.bigt.ai/apps/idif/apk',
];

export const OTA_CHANNEL = (process.env.EXPO_PUBLIC_APP_ENV || 'production').toLowerCase();

export const APP_PACKAGE = 'com.idif.app';

/** Object name for one channel, e.g. `idif-production-release-latest.json`. */
export function manifestName(channel: string = OTA_CHANNEL): string {
  return `idif-${channel}-release-latest.json`;
}

export function manifestUrl(channel: string = OTA_CHANNEL, base: string = OTA_BASE): string {
  return `${base.replace(/\/+$/, '')}/${manifestName(channel)}`;
}

/** Configured OTA prefix first, then deduplicated mirror prefixes. */
export function manifestBases(primary: string = OTA_BASE): string[] {
  const seen = new Set<string>();
  return [primary, ...OTA_MIRROR_BASES]
    .map((base) => base.replace(/\/+$/, ''))
    .filter((base) => {
      if (!base || seen.has(base)) return false;
      seen.add(base);
      return true;
    });
}

/**
 * Point an APK URL at the mirror prefix that served its manifest. Preserves
 * the object filename and leaves the manifest untouched if it cannot be
 * retargeted.
 */
export function retargetManifestUrl(manifest: OtaManifest, base: string): OtaManifest {
  const normalizedBase = base.replace(/\/+$/, '');
  const fileName = manifest.url.split('/').pop()?.split('?')[0];
  if (!fileName) return manifest;
  const currentBase = manifest.url.slice(0, manifest.url.lastIndexOf('/')).replace(/\/+$/, '');
  if (currentBase === normalizedBase) return manifest;
  return { ...manifest, url: `${normalizedBase}/${fileName}` };
}

/** Parse and validate an untrusted manifest. Returns null on any bad shape. */
export function parseManifest(value: unknown): OtaManifest | null {
  if (!value || typeof value !== 'object') return null;
  const m = value as Record<string, unknown>;
  const versionCode = Number(m.versionCode);
  const url = typeof m.url === 'string' ? m.url.trim() : '';
  if (!Number.isFinite(versionCode) || versionCode <= 0 || !url) return null;
  if (!/^https?:\/\//i.test(url)) return null;
  return {
    versionCode,
    versionName: typeof m.versionName === 'string' && m.versionName.trim() ? m.versionName : String(versionCode),
    url,
    sha256: typeof m.sha256 === 'string' ? m.sha256.toLowerCase() : undefined,
    md5: typeof m.md5 === 'string' ? m.md5.toLowerCase() : undefined,
    size: Number.isFinite(Number(m.size)) ? Number(m.size) : undefined,
    mandatory: m.mandatory === true,
    notes: typeof m.notes === 'string' ? m.notes : undefined,
    package: typeof m.package === 'string' ? m.package : undefined,
    publishedAt: typeof m.publishedAt === 'string' ? m.publishedAt : undefined,
  };
}

/** True only when the manifest is for this app and newer than the build. */
export function isUpdateAvailable(
  manifest: OtaManifest,
  currentVersionCode: number,
  currentPackage: string = APP_PACKAGE,
): boolean {
  if (manifest.package && manifest.package !== currentPackage) return false;
  return manifest.versionCode > currentVersionCode;
}
