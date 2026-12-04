import fs from 'fs';
import os from 'os';
import path from 'path';

function isWritableDir(dirPath: string): boolean {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

let cachedDataDir: string | null = null;

/**
 * Resolves a writable data directory for runtime caches and local stores.
 * Priority:
 *  1. Explicit DATA_DIR environment variable
 *  2. Hugging Face Spaces Persistent Storage mount (/data/voxcloud) when /data is writable
 *  3. OS temporary directory fallback (os.tmpdir())
 */
export function getVoxCloudDataDir(): string {
  if (cachedDataDir) return cachedDataDir;

  const envDir = (process.env.DATA_DIR || '').trim();
  if (envDir) {
    const resolved = path.resolve(envDir);
    if (isWritableDir(resolved)) {
      cachedDataDir = resolved;
      return cachedDataDir;
    }
  }

  // Hugging Face Spaces mounts Persistent Storage at /data
  try {
    if (fs.existsSync('/data')) {
      fs.accessSync('/data', fs.constants.W_OK);
      const hfDir = path.join('/data', 'voxcloud');
      if (isWritableDir(hfDir)) {
        cachedDataDir = hfDir;
        return cachedDataDir;
      }
    }
  } catch {
    // /data is not mounted or not writable; fall through to os.tmpdir()
  }

  cachedDataDir = os.tmpdir();
  return cachedDataDir;
}

export function getVoxCloudDataPath(...segments: string[]): string {
  return path.join(getVoxCloudDataDir(), ...segments);
}
