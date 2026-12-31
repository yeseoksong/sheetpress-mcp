import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { SheetPressError } from '@sheetpress/office-kernel';

const CHROME_CANDIDATES = {
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ],
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ],
};

function isExecutableFile(p) {
  try {
    const stat = fs.statSync(p);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function detectChromiumBinary(overridePath) {
  if (overridePath !== undefined && overridePath !== null && overridePath !== '') {
    return isExecutableFile(overridePath) ? overridePath : null;
  }
  if (process.env.CHROME_PATH) {
    if (isExecutableFile(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
    return null;
  }
  const list = CHROME_CANDIDATES[process.platform] || CHROME_CANDIDATES.linux;
  for (const candidate of list) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function sanitizeLeafName(rawName, ext) {
  const escapedExt = String(ext || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let base = path.basename(String(rawName || 'document'))
    .replace(/[\x00-\x1F\x7F/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (escapedExt) {
    base = base.replace(new RegExp(`${escapedExt}$`, 'i'), '');
  }
  if (ext === '.pdf' || ext === '.html') {
    base = base.replace(/\.(pdf|html)$/i, '');
  }
  base = base.slice(0, 110).trim();
  return `${base || 'document'}${ext}`;
}

export function resolveSafeWritePath(outRoot, rawFilename, expectedExt) {
  if (!outRoot) {
    throw new SheetPressError('E_OUT_DIR_REQUIRED');
  }
  let realRoot;
  try {
    realRoot = fs.realpathSync(outRoot);
    if (!fs.statSync(realRoot).isDirectory()) {
      throw new SheetPressError('E_INVALID_OUT_DIR');
    }
  } catch (err) {
    if (err instanceof SheetPressError) throw err;
    throw new SheetPressError('E_INVALID_OUT_DIR');
  }

  const rawStr = String(rawFilename || `document${expectedExt}`);
  if (rawStr.includes('\0') || rawStr.includes('..') || path.isAbsolute(rawStr) || rawStr.includes('/') || rawStr.includes('\\')) {
    throw new SheetPressError('E_PATH_ESCAPE', {
      error: `Filename must be a single plain filename inside the pinned output directory: ${rawStr}`,
    });
  }

  const safeName = sanitizeLeafName(rawStr, expectedExt);
  const candidate = path.join(realRoot, safeName);

  // Refuse existing symlinks before wx open
  try {
    const lst = fs.lstatSync(candidate);
    if (lst.isSymbolicLink()) {
      throw new SheetPressError('E_PATH_ESCAPE', { error: 'Target path is a symlink.' });
    }
  } catch (err) {
    if (err instanceof SheetPressError) throw err;
    if (err?.code !== 'ENOENT') throw err;
  }

  const realParent = fs.realpathSync(path.dirname(candidate));
  if (realParent !== realRoot && !realParent.startsWith(realRoot + path.sep)) {
    throw new SheetPressError('E_PATH_ESCAPE');
  }

  return candidate;
}

export function writeExclusiveFile(outRoot, rawFilename, ext, contentBufOrStr) {
  const targetPath = resolveSafeWritePath(outRoot, rawFilename, ext);
  let fd;
  let created = false;
  try {
    fd = fs.openSync(targetPath, 'wx', 0o600);
    created = true;
    if (Buffer.isBuffer(contentBufOrStr) || contentBufOrStr instanceof Uint8Array) {
      fs.writeFileSync(fd, contentBufOrStr);
    } else {
      fs.writeFileSync(fd, String(contentBufOrStr), 'utf8');
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
  } catch (err) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (created) {
      try { fs.unlinkSync(targetPath); } catch {}
    }
    if (err?.code === 'EEXIST') {
      throw new SheetPressError('E_INVALID_INPUT', {
        error: `Target file already exists (refusing overwrite): ${path.basename(targetPath)}`,
        details: { reason: 'EEXIST' },
      });
    }
    if (err?.code === 'ELOOP') {
      throw new SheetPressError('E_PATH_ESCAPE', { error: 'Symlink target rejected.' });
    }
    throw err;
  }
  return targetPath;
}

function runExecFile(bin, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, shell: false, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) {
        const wrapped = new Error(stderr ? `${err.message}: ${stderr.slice(0, 300)}` : err.message);
        wrapped.killed = Boolean(err.killed);
        wrapped.signal = err.signal || null;
        wrapped.code = err.code || null;
        reject(wrapped);
      } else {
        resolve();
      }
    });
  });
}

export async function renderLocalPdf({
  html,
  outRoot = null,
  filename = 'document.pdf',
  chromePathOverride,
  timeoutMs = 30000,
} = {}) {
  const chromeBin = detectChromiumBinary(chromePathOverride);
  if (outRoot) {
    // Fail fast on path escape / symlink before spawning Chrome.
    resolveSafeWritePath(outRoot, filename, chromeBin ? '.pdf' : '.html');
  }
  if (!chromeBin) {
    const hint = 'Install Google Chrome/Chromium or set CHROME_PATH to emit direct PDFs.';
    if (outRoot) {
      const output_path = writeExclusiveFile(outRoot, filename, '.html', html);
      return { format: 'html_file', output_path, hint };
    }
    return { format: 'html_fallback', html, hint };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-pdf-'));
  try {
    fs.chmodSync(tmpDir, 0o700);
    const tmpHtml = path.join(tmpDir, 'doc.html');
    const tmpPdf = path.join(tmpDir, 'out.pdf');
    const tmpProfile = path.join(tmpDir, 'profile');
    fs.mkdirSync(tmpProfile, { mode: 0o700 });
    fs.writeFileSync(tmpHtml, html, { encoding: 'utf8', mode: 0o600 });

    const args = [
      '--headless=new',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      '--no-first-run',
      '--disable-default-apps',
      '--no-pdf-header-footer',
      `--user-data-dir=${tmpProfile}`,
      `--print-to-pdf=${tmpPdf}`,
      pathToFileURL(tmpHtml).href,
    ];

    try {
      await runExecFile(chromeBin, args, timeoutMs);
    } catch (err) {
      const timedOut = Boolean(err?.killed)
        || err?.signal === 'SIGTERM'
        || err?.signal === 'SIGKILL'
        || err?.code === 'ETIMEDOUT'
        || /ETIMEDOUT|timed out|killed/i.test(String(err?.message || ''));
      if (timedOut) {
        throw new SheetPressError('E_RENDER_TIMEOUT', { error: err.message });
      }
      throw new SheetPressError('E_INVALID_INPUT', { error: `Chromium PDF render failed: ${err.message}` });
    }

    if (!fs.existsSync(tmpPdf)) {
      throw new SheetPressError('E_INVALID_INPUT', { error: 'Chromium did not emit PDF output.' });
    }
    const pdfBuf = fs.readFileSync(tmpPdf);
    if (outRoot) {
      const output_path = writeExclusiveFile(outRoot, filename, '.pdf', pdfBuf);
      return { format: 'pdf_file', output_path, bytes: pdfBuf.byteLength };
    }
    return { format: 'pdf_base64', pdf_base64: pdfBuf.toString('base64'), bytes: pdfBuf.byteLength };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best effort cleanup
    }
  }
}
