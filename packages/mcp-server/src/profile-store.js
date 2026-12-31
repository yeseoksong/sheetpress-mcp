import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  SheetPressError,
  defaultStyleProfile,
  validateStyleProfile,
  MAX_PROFILE_BYTES,
} from '@sheetpress/office-kernel';

export function resolveProfilePath(explicitPath) {
  const raw = explicitPath || process.env.SHEETPRESS_PROFILE_PATH || path.join(os.homedir(), '.sheetpress', 'style-profile.json');
  return path.resolve(raw);
}

function assertNotSymlinkIfExists(targetPath) {
  try {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      throw new SheetPressError('E_PATH_ESCAPE', {
        error: 'Style profile path must not be a symlink.',
      });
    }
    return stat;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

export function loadStyleProfile(explicitPath) {
  const filePath = resolveProfilePath(explicitPath);
  const stat = assertNotSymlinkIfExists(filePath);
  if (!stat) return defaultStyleProfile();
  if (stat.size > MAX_PROFILE_BYTES) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `Style profile exceeds ${MAX_PROFILE_BYTES} byte cap.`,
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return defaultStyleProfile();
  }
  const check = validateStyleProfile(parsed);
  if (!check.ok) {
    throw new SheetPressError('E_INVALID_INPUT', { error: check.error });
  }
  return check.profile;
}

export function saveStyleProfile(profile, explicitPath) {
  const check = validateStyleProfile(profile, { maxBytes: MAX_PROFILE_BYTES });
  if (!check.ok) {
    throw new SheetPressError('E_INVALID_INPUT', { error: check.error });
  }
  const filePath = resolveProfilePath(explicitPath);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNotSymlinkIfExists(filePath);

  const json = JSON.stringify(check.profile, null, 2);
  const byteLen = Buffer.byteLength(json, 'utf8');
  if (byteLen > MAX_PROFILE_BYTES) {
    throw new SheetPressError('E_INVALID_INPUT', {
      error: `Style profile exceeds ${MAX_PROFILE_BYTES} byte cap.`,
    });
  }

  const tmpPath = path.join(dir, `.style-profile.${crypto.randomBytes(6).toString('hex')}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmpPath, 'wx', 0o600);
    fs.writeFileSync(fd, json, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    assertNotSymlinkIfExists(filePath);
    fs.renameSync(tmpPath, filePath);
    fs.chmodSync(filePath, 0o600);
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    try { fs.unlinkSync(tmpPath); } catch {}
    throw err;
  }
  return check.profile;
}
