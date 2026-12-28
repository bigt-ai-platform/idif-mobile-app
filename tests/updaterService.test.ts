import { Platform } from 'react-native';
import type { OtaManifest } from '@/lib/ota';

type DownloadCall = {
  url: string;
  destination: string;
  headers: Record<string, string>;
};

type DownloadScript = {
  data: Uint8Array;
  /** Write this many bytes before rejecting; omit to complete normally. */
  failAfter?: number;
  /** Pretend the server ignores Range and returns the whole object. */
  ignoreRange?: boolean;
};

function mockMd5(bytes: Uint8Array): string {
  let hash = 0;
  for (const byte of bytes) hash = (hash * 31 + byte) >>> 0;
  return hash.toString(16).padStart(32, '0');
}

const mockFs = {
  files: new Map<string, Uint8Array>(),
  downloadCalls: [] as DownloadCall[],
  downloadScripts: [] as DownloadScript[],
};

jest.mock('expo-file-system', () => {
  class MockFileHandle {
    private readonly path: string;
    private offset: number;

    constructor(path: string, mode: string) {
      this.path = path;
      this.offset = mode === 'wa' ? (mockFs.files.get(path)?.byteLength ?? 0) : 0;
    }

    readBytes(length: number): Uint8Array {
      const data = mockFs.files.get(this.path) ?? new Uint8Array();
      const bytes = data.slice(this.offset, this.offset + length);
      this.offset += bytes.length;
      return bytes;
    }

    writeBytes(bytes: Uint8Array): void {
      const data = mockFs.files.get(this.path) ?? new Uint8Array();
      const next = new Uint8Array(Math.max(data.length, this.offset + bytes.length));
      next.set(data.subarray(0, Math.min(data.length, this.offset)));
      next.set(bytes, this.offset);
      mockFs.files.set(this.path, next);
      this.offset += bytes.length;
    }

    close(): void {}
  }

  class MockFile {
    readonly path: string;

    constructor(parent: { path: string } | string, name?: string) {
      const parentPath = typeof parent === 'string' ? parent : parent.path;
      this.path = name ? `${parentPath.replace(/\/+$/, '')}/${name}` : parentPath;
    }

    get uri(): string {
      return `file://${this.path}`;
    }

    get contentUri(): string {
      return `content://com.idif.app.FileSystemFileProvider${this.path}`;
    }

    get exists(): boolean {
      return mockFs.files.has(this.path);
    }

    get size(): number {
      return mockFs.files.get(this.path)?.byteLength ?? 0;
    }

    get md5(): string | null {
      const data = mockFs.files.get(this.path);
      return data ? mockMd5(data) : null;
    }

    create(options?: { overwrite?: boolean }): void {
      if (this.exists && !options?.overwrite) throw new Error('file exists');
      mockFs.files.set(this.path, new Uint8Array());
    }

    delete(): void {
      if (!this.exists) throw new Error('file missing');
      mockFs.files.delete(this.path);
    }

    open(mode: string): MockFileHandle {
      return new MockFileHandle(this.path, mode);
    }

    async move(destination: MockFile, options?: { overwrite?: boolean }): Promise<void> {
      const data = mockFs.files.get(this.path);
      if (!data) throw new Error('file missing');
      if (destination.exists && !options?.overwrite) throw new Error('destination exists');
      mockFs.files.set(destination.path, data);
      mockFs.files.delete(this.path);
    }

    static async downloadFileAsync(
      url: string,
      destination: MockFile,
      options?: {
        headers?: Record<string, string>;
        onProgress?: (progress: { bytesWritten: number; totalBytes: number }) => void;
      },
    ): Promise<MockFile> {
      const headers = options?.headers ?? {};
      mockFs.downloadCalls.push({ url, destination: destination.path, headers });
      const script = mockFs.downloadScripts.shift();
      if (!script) throw new Error('Unexpected download call');

      const range = headers.Range ?? headers.range;
      const match = range ? /^bytes=(\d+)-$/.exec(range) : null;
      const offset = match ? Number(match[1]) : 0;
      const payload = script.ignoreRange ? script.data : script.data.slice(offset);
      const bytesToWrite = script.failAfter ?? payload.length;
      const written = payload.slice(0, Math.min(bytesToWrite, payload.length));

      mockFs.files.set(destination.path, written);
      options?.onProgress?.({ bytesWritten: written.length, totalBytes: payload.length });

      if (script.failAfter !== undefined && script.failAfter < payload.length) {
        throw new Error('socket reset');
      }
      return destination;
    }
  }

  return {
    File: MockFile,
    FileMode: {
      ReadOnly: 'r',
      Append: 'wa',
    },
    Paths: {
      cache: { path: '/cache' },
    },
  };
});

jest.mock('expo-application', () => ({
  nativeBuildVersion: '1000016',
  nativeApplicationVersion: '1.0.16',
}));

jest.mock('expo-intent-launcher', () => ({
  startActivityAsync: jest.fn().mockResolvedValue(undefined),
}));

import {
  checkForUpdate,
  describeUpdateError,
  downloadAndInstall,
} from '@/services/updaterService';

const intentLauncher = jest.requireMock('expo-intent-launcher') as {
  startActivityAsync: jest.Mock;
};

const APK_BYTES = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
const LONG_APK = new Uint8Array(100).map((_, index) => (index * 7 + 3) % 256);

function manifest(overrides: Partial<OtaManifest> = {}): OtaManifest {
  return {
    versionName: '1.0.18',
    versionCode: 1000018,
    url: 'https://s3.bigt.ai/apps/idif/apk/idif-production-release-1.0.18.apk',
    md5: mockMd5(APK_BYTES),
    size: APK_BYTES.length,
    package: 'com.idif.app',
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
const originalFetch = global.fetch;

function setPlatform(os: 'android' | 'ios' | 'web'): void {
  Object.defineProperty(Platform, 'OS', {
    configurable: true,
    value: os,
  });
}

describe('updater service', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFs.files.clear();
    mockFs.downloadCalls = [];
    mockFs.downloadScripts = [];
    setPlatform('android');
  });

  afterAll(() => {
    if (originalPlatformDescriptor) {
      Object.defineProperty(Platform, 'OS', originalPlatformDescriptor);
    }
    global.fetch = originalFetch;
  });

  it('retries the configured manifest host, then falls back to the mirror', async () => {
    const fetchMock = jest
      .fn()
      .mockRejectedValueOnce(new Error('fetch failed: '))
      .mockRejectedValueOnce(new Error('fetch failed: '))
      .mockResolvedValueOnce(jsonResponse({ ...manifest(), url: manifest().url }));
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await checkForUpdate();

    expect(result.status).toBe('available');
    if (result.status !== 'available') return;
    expect(result.manifest.url).toContain('https://s3-eu.bigt.ai/apps/idif/apk/');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0][0])).toContain('https://s3.bigt.ai/');
    expect(String(fetchMock.mock.calls[2][0])).toContain('https://s3-eu.bigt.ai/');
  });

  it('does not surface a bare fetch failed when all manifest hosts fail', async () => {
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('fetch failed: ')) as unknown as typeof fetch;

    const result = await checkForUpdate();

    expect(result.status).toBe('unavailable');
    if (result.status !== 'unavailable') return;
    expect(result.reason).not.toBe('fetch failed');
    expect(result.reason).not.toBe('fetch failed: ');
    expect(result.reason).toContain('Network request failed');
  });

  it('keeps useful detail from fetch errors', () => {
    expect(describeUpdateError(new Error('fetch failed: timeout'))).toBe('timeout');
    expect(describeUpdateError(new Error('fetch failed'))).toContain('Network request failed');
    const withCause = Object.assign(new Error('fetch failed: '), {
      cause: new Error('unknown host'),
    });
    expect(describeUpdateError(withCause)).toBe('unknown host');
  });

  it('resumes a partial APK download with a Range request', async () => {
    mockFs.downloadScripts.push(
      { data: APK_BYTES, failAfter: 4 },
      { data: APK_BYTES },
    );
    const progress: number[] = [];

    await downloadAndInstall(manifest(), (fraction) => progress.push(fraction));

    expect(mockFs.downloadCalls).toHaveLength(2);
    expect(mockFs.downloadCalls[0].headers.Range).toBeUndefined();
    expect(mockFs.downloadCalls[1].headers.Range).toBe('bytes=4-');
    expect(mockFs.files.get('/cache/idif-update-1000018.apk')).toEqual(APK_BYTES);
    expect(progress[progress.length - 1]).toBe(1);
    expect(intentLauncher.startActivityAsync).toHaveBeenCalledWith(
      'android.intent.action.VIEW',
      expect.objectContaining({
        data: 'content://com.idif.app.FileSystemFileProvider/cache/idif-update-1000018.apk',
        type: 'application/vnd.android.package-archive',
      }),
    );
  });

  it('restarts from byte zero when a completed download fails its checksum', async () => {
    const corrupted = new Uint8Array([8, 7, 6, 5, 4, 3, 2, 1]);
    mockFs.downloadScripts.push({ data: corrupted }, { data: APK_BYTES });

    await downloadAndInstall(manifest());

    expect(mockFs.downloadCalls).toHaveLength(2);
    expect(mockFs.downloadCalls[1].headers.Range).toBeUndefined();
    expect(mockFs.files.get('/cache/idif-update-1000018.apk')).toEqual(APK_BYTES);
  });

  it('accepts a full response when the server ignores Range', async () => {
    mockFs.files.set('/cache/idif-update-1000018.apk.part', APK_BYTES.slice(0, 4));
    mockFs.downloadScripts.push({ data: APK_BYTES, ignoreRange: true });

    await downloadAndInstall(manifest());

    expect(mockFs.files.get('/cache/idif-update-1000018.apk')).toEqual(APK_BYTES);
    expect(mockFs.downloadCalls[0].headers.Range).toBe('bytes=4-');
  });

  it('keeps resuming past the retry cap when every request still adds bytes', async () => {
    const longManifest = manifest({ md5: mockMd5(LONG_APK), size: LONG_APK.length });
    // 8 requests of 13 bytes each: a link that drops every few MB used to
    // exhaust the 6-attempt budget around 80% of the APK.
    for (let index = 0; index < 8; index++) {
      mockFs.downloadScripts.push({ data: LONG_APK, failAfter: 13 });
    }
    const progress: number[] = [];

    await downloadAndInstall(longManifest, (fraction) => progress.push(fraction));

    expect(mockFs.downloadCalls).toHaveLength(8);
    expect(mockFs.downloadCalls[7].headers.Range).toBe('bytes=91-');
    expect(mockFs.files.get('/cache/idif-update-1000018.apk')).toEqual(LONG_APK);
    expect(progress[progress.length - 1]).toBe(1);
  });

  it('gives up after repeated requests that deliver no bytes', async () => {
    jest.useFakeTimers();
    try {
      const longManifest = manifest({ md5: mockMd5(LONG_APK), size: LONG_APK.length });
      for (let index = 0; index < 6; index++) {
        mockFs.downloadScripts.push({ data: LONG_APK, failAfter: 0 });
      }

      const pending = downloadAndInstall(longManifest);
      const rejection = expect(pending).rejects.toThrow(
        'Could not download the update: socket reset',
      );
      await jest.advanceTimersByTimeAsync(20_000);
      await rejection;

      expect(mockFs.downloadCalls).toHaveLength(6);
      expect(intentLauncher.startActivityAsync).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
