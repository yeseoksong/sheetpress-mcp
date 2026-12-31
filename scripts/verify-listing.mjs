import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_MCP_SCHEMA = 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json';
const EXPECTED_GLAMA_SCHEMA = 'https://glama.ai/mcp/schemas/server.json';
const NAME_RE = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;
const EXACT_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const REQUIRED_FILES = [
  'LICENSE',
  '.gitignore',
  'package.json',
  'README.md',
  'server.json',
  'manifests/server.with-npm.json',
  'skills/sheetpress-office-kernel/SKILL.md',
  'packages/office-kernel/src/index.js',
  'packages/mcp-server/src/server.js',
  'smithery.yaml',
  'glama.json',
  'Dockerfile',
  'scripts/verify-listing.mjs',
  'examples/invoice-sample.csv',
  'examples/invoice-audit.json',
  'examples/invoice-classic.pdf',
  'examples/executive-brief-modern.pdf',
  'examples/theme-preview-matrix.html',
];

const SECRET_PATTERNS = [
  /sp_live_[A-Za-z0-9_-]{16,}/,
  /polar_oat_[A-Za-z0-9_-]{8,}/,
  /polar_whs_[A-Za-z0-9_-]{8,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /AKfycb[A-Za-z0-9_-]{20,}/,
  /AIza[A-Za-z0-9_-]{20,}/,
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildDynamicLeakPatterns() {
  const patterns = [
    new RegExp('\\x2fUsers\\x2f'),
    new RegExp('[A-Za-z]:\\\\Users\\\\'),
    new RegExp('\\x2eloc' + 'al\\b', 'i'),
  ];
  const ignoreGeneric = new Set(['node', 'root', 'user', 'admin', 'ubuntu', 'runner', 'localhost', 'home']);
  const rawTokens = [];
  try {
    const u = os.userInfo()?.username;
    if (u) rawTokens.push(u);
  } catch {
    // ignore environments where userInfo is unavailable
  }
  try {
    const host = os.hostname()?.split('.')[0];
    if (host) rawTokens.push(host);
  } catch {
    // ignore
  }
  const extra = process.env.SHEETPRESS_EXTRA_LEAK_TOKENS || '';
  for (const part of extra.split(',')) {
    if (part.trim()) rawTokens.push(part.trim());
  }
  const seen = new Set();
  for (const tok of rawTokens) {
    const clean = tok.trim();
    const lower = clean.toLowerCase();
    if (clean.length < 4 || ignoreGeneric.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    patterns.push(new RegExp(escapeRegex(clean), 'i'));
  }
  return patterns;
}

const LEAK_PATTERNS = buildDynamicLeakPatterns();
const EMOJI_RE = /(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}/u;

const errors = [];

function fail(msg) {
  errors.push(msg);
}

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function assertHttpsUrl(val, label) {
  if (typeof val !== 'string') {
    fail(`${label} must be a string URL`);
    return;
  }
  let parsed;
  try {
    parsed = new URL(val);
  } catch {
    fail(`${label} is not a valid URL: ${val}`);
    return;
  }
  if (parsed.protocol !== 'https:') {
    fail(`${label} must use https:// scheme: ${val}`);
  }
}

function checkMcpManifest(relPath, { mode }) {
  let obj;
  try {
    obj = JSON.parse(readText(relPath));
  } catch (err) {
    fail(`${relPath}: invalid JSON (${err.message})`);
    return;
  }
  if (obj.$schema !== EXPECTED_MCP_SCHEMA) {
    fail(`${relPath}: $schema must equal ${EXPECTED_MCP_SCHEMA}`);
  }
  if (typeof obj.name !== 'string' || obj.name.length < 3 || obj.name.length > 200 || !NAME_RE.test(obj.name)) {
    fail(`${relPath}: invalid reverse-DNS name: ${obj.name}`);
  }
  if (typeof obj.title !== 'string' || obj.title.length < 1 || obj.title.length > 100) {
    fail(`${relPath}: title must be 1..100 chars`);
  }
  if (typeof obj.description !== 'string' || obj.description.length < 1 || obj.description.length > 100) {
    fail(`${relPath}: description must be 1..100 chars (got ${typeof obj.description === 'string' ? obj.description.length : 'non-string'})`);
  }
  if (typeof obj.version !== 'string' || !EXACT_SEMVER_RE.test(obj.version)) {
    fail(`${relPath}: version must be exact semver without range: ${obj.version}`);
  }
  if (obj.websiteUrl !== undefined) {
    assertHttpsUrl(obj.websiteUrl, `${relPath}.websiteUrl`);
  }
  if (!obj.repository || obj.repository.source !== 'github' || obj.repository.url !== 'https://github.com/yeseoksong/sheetpress-mcp') {
    fail(`${relPath}: repository must point to https://github.com/yeseoksong/sheetpress-mcp (source: "github")`);
  }
  if (Array.isArray(obj.icons)) {
    for (const [idx, icon] of obj.icons.entries()) {
      assertHttpsUrl(icon.src, `${relPath}.icons[${idx}].src`);
    }
  }
  if (!Array.isArray(obj.remotes) || obj.remotes.length === 0) {
    fail(`${relPath}: remotes[] must be a non-empty array`);
  } else {
    for (const [idx, r] of obj.remotes.entries()) {
      if (r.type !== 'streamable-http' && r.type !== 'sse') {
        fail(`${relPath}.remotes[${idx}].type invalid: ${r.type}`);
      }
      assertHttpsUrl(r.url, `${relPath}.remotes[${idx}].url`);
    }
  }

  const requirePackages = mode === 'staged_with_npm' || Array.isArray(obj.packages);
  if (requirePackages) {
    if (!Array.isArray(obj.packages) || obj.packages.length === 0) {
      fail(`${relPath}: packages[] must be a non-empty array for version ${obj.version}`);
    } else {
      for (const [idx, p] of obj.packages.entries()) {
        if (!p.registryType || !p.identifier || !p.transport?.type) {
          fail(`${relPath}.packages[${idx}] missing registryType/identifier/transport.type`);
        }
        if (typeof p.version !== 'string' || !EXACT_SEMVER_RE.test(p.version)) {
          fail(`${relPath}.packages[${idx}].version must be exact semver: ${p.version}`);
        } else if (p.version !== obj.version) {
          fail(`${relPath}.packages[${idx}].version (${p.version}) must match manifest version (${obj.version})`);
        }
      }
    }
    if (mode === 'root' && fs.existsSync(path.join(ROOT, 'Dockerfile'))) {
      const docker = readText('Dockerfile');
      if (!docker.includes(`@sheetpress/mcp@${obj.version}`)) {
        fail(`Dockerfile: expected @sheetpress/mcp@${obj.version} to match root server.json version`);
      }
    }
  }
}

function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, base));
    } else if (entry.isFile()) {
      out.push(path.relative(base, full).split(path.sep).join('/'));
    }
  }
  return out;
}

// 1. Required files
for (const rel of REQUIRED_FILES) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    fail(`Missing required file: ${rel}`);
  }
}

// 2. Manifest checks
if (fs.existsSync(path.join(ROOT, 'server.json'))) {
  checkMcpManifest('server.json', { mode: 'root' });
}
if (fs.existsSync(path.join(ROOT, 'manifests/server.with-npm.json'))) {
  checkMcpManifest('manifests/server.with-npm.json', { mode: 'staged_with_npm' });
}

// 3. Glama manifest
if (fs.existsSync(path.join(ROOT, 'glama.json'))) {
  try {
    const glama = JSON.parse(readText('glama.json'));
    if (glama.$schema !== EXPECTED_GLAMA_SCHEMA) {
      fail(`glama.json: $schema must equal ${EXPECTED_GLAMA_SCHEMA}`);
    }
    if (!Array.isArray(glama.maintainers) || glama.maintainers.length === 0) {
      fail('glama.json: maintainers must be a non-empty array');
    } else {
      const seen = new Set();
      for (const m of glama.maintainers) {
        if (typeof m !== 'string' || !m.trim()) fail('glama.json: maintainer must be non-empty string');
        if (seen.has(m)) fail(`glama.json: duplicate maintainer ${m}`);
        seen.add(m);
      }
    }
  } catch (err) {
    fail(`glama.json: invalid JSON (${err.message})`);
  }
}

// 4. Smithery manifest
if (fs.existsSync(path.join(ROOT, 'smithery.yaml'))) {
  const smithery = readText('smithery.yaml');
  for (const token of ['runtime: node', 'startCommand:', 'type: stdio', 'configSchema:', 'commandFunction:', '@sheetpress/mcp', 'exampleConfig:']) {
    if (!smithery.includes(token)) {
      fail(`smithery.yaml: missing required token "${token}"`);
    }
  }
}

// 5. Examples checks
for (const pdfRel of ['examples/invoice-classic.pdf', 'examples/executive-brief-modern.pdf']) {
  const full = path.join(ROOT, pdfRel);
  if (!fs.existsSync(full)) continue;
  const buf = fs.readFileSync(full);
  if (buf.byteLength <= 10000) {
    fail(`${pdfRel}: expected > 10000 bytes, got ${buf.byteLength}`);
  }
  const magic = buf.subarray(0, 5).toString('ascii');
  if (magic !== '%PDF-') {
    fail(`${pdfRel}: missing %PDF- magic header (got ${JSON.stringify(magic)})`);
  }
}
if (fs.existsSync(path.join(ROOT, 'examples/invoice-audit.json'))) {
  try {
    const parsed = JSON.parse(readText('examples/invoice-audit.json'));
    if (!parsed || typeof parsed !== 'object') fail('examples/invoice-audit.json: must be a JSON object');
  } catch (err) {
    fail(`examples/invoice-audit.json: invalid JSON (${err.message})`);
  }
}

// 6. Privacy, secret & OS emoji scan across ALL files (including self and PDF metadata/streams)
const scannedFiles = walkFiles(ROOT);
let pdfScannedCount = 0;
let textScannedCount = 0;
for (const rel of scannedFiles) {
  const full = path.join(ROOT, rel);
  const isPdf = rel.toLowerCase().endsWith('.pdf');
  const content = isPdf ? fs.readFileSync(full).toString('latin1') : fs.readFileSync(full, 'utf8');
  if (isPdf) pdfScannedCount++;
  else textScannedCount++;

  for (const re of SECRET_PATTERNS) {
    if (re.test(content)) fail(`${rel}: matched forbidden secret pattern ${re}`);
  }
  for (const re of LEAK_PATTERNS) {
    if (re.test(content)) fail(`${rel}: matched forbidden local path/host leak ${re}`);
  }
  if (!isPdf && EMOJI_RE.test(content)) {
    const m = content.match(EMOJI_RE);
    fail(`${rel}: contains forbidden OS Unicode emoji (${JSON.stringify(m?.[0])})`);
  }
}

if (errors.length > 0) {
  process.stderr.write(`[LISTING VERIFY FAIL] ${errors.length} issue(s):\n`);
  for (const e of errors) process.stderr.write(`  - ${e}\n`);
  process.exit(1);
}

process.stdout.write(
  `[LISTING VERIFY PASS] ${REQUIRED_FILES.length} required files ok; scanned ${textScannedCount} text + ${pdfScannedCount} pdf file(s) (incl. self) with ${LEAK_PATTERNS.length} dynamic leak rules; 0 secrets, 0 leaks, 0 emojis.\n`
);
