import { auth } from './firebase';

function isStartingServerHtml(contentType: string, rawText: string, status: number): boolean {
  if (status === 502 || status === 503 || status === 504) {
    return !contentType.toLowerCase().includes('application/json');
  }
  const lower = rawText.toLowerCase();
  return (
    !contentType.toLowerCase().includes('application/json') &&
    (lower.includes('starting server') ||
      lower.includes('starting container') ||
      lower.includes('waking up') ||
      lower.includes('please wait while the server starts'))
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForExpressHealth(maxAttempts = 6): Promise<boolean> {
  const delays = [1000, 1500, 2000, 2500, 3000, 3500];
  for (let i = 0; i < maxAttempts; i += 1) {
    try {
      const healthResp = await fetch('/api/health', {
        credentials: 'include',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      });
      const ct = healthResp.headers.get('content-type') || '';
      if (healthResp.ok && ct.toLowerCase().includes('application/json')) {
        const json = (await healthResp.json()) as { status?: string };
        if (json?.status === 'ok') {
          return true;
        }
      }
    } catch {
      // Server still booting
    }
    await sleep(delays[i] || 2500);
  }
  return false;
}

export async function pingBackendHealth(): Promise<boolean> {
  try {
    const resp = await fetch('/api/health', {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const ct = resp.headers.get('content-type') || '';
    return resp.ok && ct.toLowerCase().includes('application/json');
  } catch {
    return false;
  }
}

// In-memory session token for phone+password Employee logins (never stored in localStorage/sessionStorage)
let employeeSessionToken: string | null = null;

export function setEmployeeSessionToken(token: string | null): void {
  employeeSessionToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function getEmployeeSessionToken(): string | null {
  return employeeSessionToken;
}

export function clearEmployeeSessionToken(): void {
  employeeSessionToken = null;
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const maxColdStartRetries = 3;

  for (let attempt = 0; attempt <= maxColdStartRetries; attempt += 1) {
    const user = auth.currentUser;
    const firebaseToken = user ? await user.getIdToken() : '';

    const headers = new Headers(options.headers || {});
    if (firebaseToken) {
      // Use X-Firebase-Auth instead of Authorization so Cloud Run / AI Studio auth proxy
      // never intercepts or replaces our Firebase ID token with a login HTML page.
      headers.set('X-Firebase-Auth', firebaseToken);
    } else if (employeeSessionToken) {
      headers.set('X-Employee-Auth', employeeSessionToken);
    }
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json');
    }
    if (options.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const resp = await fetch(url, {
      credentials: 'include',
      cache: 'no-store',
      ...options,
      headers,
    });

    const contentType = resp.headers.get('content-type') || '';
    const rawText = await resp.text();

    let data: ({ error?: string; message?: string } & Partial<T>) | null = null;
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText) as { error?: string; message?: string } & Partial<T>;
      } catch {
        data = null;
      }
    }

    // If proxy intercepted before reaching Express (e.g. cold-start "Starting Server..." page),
    // wait for /api/health to confirm Express is awake and retry safely without duplicate sends.
    if (!data && isStartingServerHtml(contentType, rawText, resp.status) && attempt < maxColdStartRetries) {
      await waitForExpressHealth(5);
      continue;
    }

    if (!resp.ok) {
      throw new Error(
        data?.error ||
          data?.message ||
          `Request to ${url} failed with HTTP ${resp.status}`
      );
    }

    if (!data) {
      const titleMatch = rawText.match(/<title[^>]*>([^<]+)<\/title>/i);
      const snippet = titleMatch?.[1]?.trim() || rawText.replace(/\s+/g, ' ').trim().slice(0, 120);
      const redirected = resp.redirected ? ` (redirected to ${resp.url})` : '';
      throw new Error(
        `Backend API (${url}) returned ${contentType || 'non-JSON'} (HTTP ${resp.status})${redirected}${
          snippet ? `: "${snippet}"` : ''
        }. Wait 5 seconds for the backend server to finish waking up and try again.`
      );
    }

    return data as T;
  }

  throw new Error(`Backend API (${url}) did not wake up in time. Please refresh and try again.`);
}

export interface CachedMediaBlob {
  blobUrl: string;
  blob: Blob;
  mimeType: string;
  size: number;
}

const mediaBlobCache = new Map<string, CachedMediaBlob>();
const mediaBlobInFlight = new Map<string, Promise<CachedMediaBlob>>();

export function getCachedMediaBlob(url: string): CachedMediaBlob | null {
  return mediaBlobCache.get(url) || null;
}

export function registerLocalMediaBlob(
  mediaUrl: string,
  file: Blob,
  mimeType?: string
): CachedMediaBlob {
  const existing = mediaBlobCache.get(mediaUrl);
  if (existing) return existing;
  const resolvedMime = (mimeType || file.type || 'application/octet-stream').split(';')[0].trim();
  const blobUrl = URL.createObjectURL(file);
  const entry: CachedMediaBlob = {
    blobUrl,
    blob: file,
    mimeType: resolvedMime,
    size: file.size,
  };
  mediaBlobCache.set(mediaUrl, entry);
  return entry;
}

export async function fetchAuthenticatedMediaBlob(url: string): Promise<CachedMediaBlob> {
  const cached = mediaBlobCache.get(url);
  if (cached) return cached;

  const inflight = mediaBlobInFlight.get(url);
  if (inflight) return inflight;

  const loader = (async (): Promise<CachedMediaBlob> => {
    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const user = auth.currentUser;
      const firebaseToken = user ? await user.getIdToken() : '';
      const headers = new Headers();
      if (firebaseToken) {
        headers.set('X-Firebase-Auth', firebaseToken);
      } else if (employeeSessionToken) {
        headers.set('X-Employee-Auth', employeeSessionToken);
      }

      const resp = await fetch(url, {
        credentials: 'include',
        headers,
      });

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok) {
        if ((resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt < maxRetries) {
          await waitForExpressHealth(4);
          continue;
        }
        let errText = `Media request failed (HTTP ${resp.status})`;
        if (contentType.includes('application/json')) {
          try {
            const errJson = (await resp.json()) as { error?: string };
            if (errJson?.error) errText = errJson.error;
          } catch {
            // ignore
          }
        }
        throw new Error(errText);
      }

      if (contentType.includes('text/html') && attempt < maxRetries) {
        await waitForExpressHealth(4);
        continue;
      }

      const blob = await resp.blob();
      const mimeType = (blob.type || contentType || 'application/octet-stream').split(';')[0].trim();
      const blobUrl = URL.createObjectURL(blob);
      const entry: CachedMediaBlob = {
        blobUrl,
        blob,
        mimeType,
        size: blob.size,
      };
      mediaBlobCache.set(url, entry);
      return entry;
    }
    throw new Error('Unable to load media file from server');
  })();

  mediaBlobInFlight.set(url, loader);
  try {
    return await loader;
  } finally {
    mediaBlobInFlight.delete(url);
  }
}

export function triggerBlobDownload(href: string, fileName: string): void {
  const safeName = (fileName || 'download').replace(/[\r\n\0/\\]+/g, '_').slice(0, 180);
  const link = document.createElement('a');
  link.href = href;
  link.download = safeName;
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

