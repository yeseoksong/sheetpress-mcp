import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL_ROOT = fs.realpathSync(ROOT);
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
  '.github/dependabot.yml',
  '.github/workflows/ci.yml',
  '.github/workflows/codeql.yml',
  'scripts/verify-listing.mjs',
  'scripts/smoke-mcp.mjs',
  'scripts/bench-tokens.mjs',
  'examples/invoice-sample.csv',
  'examples/invoice-audit.json',
  'examples/invoice-classic.pdf',
  'examples/executive-brief-modern.pdf',
  'examples/theme-preview-matrix.html',
  'examples/workflows/README.md',
  'examples/workflows/n8n-invoice-audit-and-pdf.json',
  'examples/workflows/make-http-blueprint.md',
  'examples/workflows/openai-custom-gpt-action.md',
];

const SECRET_RULES = [
  { id: 'SECRET_SHEETPRESS_KEY', re: /sp_live_[A-Za-z0-9_-]{16,}/ },
  { id: 'SECRET_POLAR_OAT', re: /polar_oat_[A-Za-z0-9_-]{8,}/ },
  { id: 'SECRET_POLAR_WHS', re: /polar_whs_[A-Za-z0-9_-]{8,}/ },
  { id: 'SECRET_GH_CLASSIC', re: /ghp_[A-Za-z0-9]{20,}/ },
  { id: 'SECRET_GH_FINE', re: /github_pat_[A-Za-z0-9_]{20,}/ },
  { id: 'SECRET_GAS_EXEC', re: /AKfycb[A-Za-z0-9_-]{20,}/ },
  { id: 'SECRET_GOOGLE_API', re: /AIza[A-Za-z0-9_-]{20,}/ },
];

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildDynamicLeakRules() {
  const rules = [
    { id: 'LEAK_POSIX_USERS_PATH', re: new RegExp('\\x2fUsers\\x2f') },
    { id: 'LEAK_WIN_USERS_PATH', re: new RegExp('[A-Za-z]:\\\\Users\\\\') },
    { id: 'LEAK_MDNS_DOMAIN', re: new RegExp('\\x2eloc' + 'al\\b', 'i') },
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
  let dynIdx = 0;
  for (const tok of rawTokens) {
    const clean = tok.trim();
    const lower = clean.toLowerCase();
    if (clean.length < 4 || ignoreGeneric.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    dynIdx += 1;
    rules.push({ id: `LEAK_HOST_TOKEN_${dynIdx}`, re: new RegExp(escapeRegex(clean), 'i') });
  }
  return rules;
}

const LEAK_RULES = buildDynamicLeakRules();
const EMOJI_RE = /(?![\u00A9\u00AE\u2122])\p{Extended_Pictographic}/u;

const errors = [];

function fail(code, relPath = null) {
  errors.push(relPath ? `${relPath}: ${code}` : code);
}

function isInsideRoot(absPath) {
  let real;
  try {
    real = fs.realpathSync(absPath);
  } catch {
    return false;
  }
  const rel = path.relative(REAL_ROOT, real);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function walkFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      fail('E_SYMLINK_FORBIDDEN', rel);
      continue;
    }
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, base));
    } else if (entry.isFile()) {
      if (!isInsideRoot(full)) {
        fail('E_PATH_ESCAPES_ROOT', rel);
        continue;
      }
      out.push(rel);
    }
  }
  return out;
}

function collectFilesToScan() {
  const gitDir = path.join(ROOT, '.git');
  if (fs.existsSync(gitDir)) {
    let raw;
    try {
      raw = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
    } catch {
      fail('E_GIT_LS_FILES_FAILED');
      return { mode: 'git', files: [], trackedSet: null };
    }
    const tracked = raw.split('\0').filter(Boolean);
    const trackedSet = new Set(tracked);
    const verified = [];
    for (const rel of tracked) {
      if (/(?:^|\/)node_modules(?:\/|$)/.test(rel)) {
        fail('E_TRACKED_NODE_MODULES', rel);
        continue;
      }
      const full = path.join(ROOT, rel);
      let lstat;
      try {
        lstat = fs.lstatSync(full);
      } catch {
        fail('E_TRACKED_FILE_MISSING', rel);
        continue;
      }
      if (lstat.isSymbolicLink()) {
        fail('E_SYMLINK_FORBIDDEN', rel);
        continue;
      }
      if (!lstat.isFile()) {
        fail('E_NOT_REGULAR_FILE', rel);
        continue;
      }
      if (!isInsideRoot(full)) {
        fail('E_PATH_ESCAPES_ROOT', rel);
        continue;
      }
      verified.push(rel);
    }
    return { mode: 'git', files: verified, trackedSet };
  }
  return { mode: 'fs', files: walkFiles(ROOT), trackedSet: null };
}

const scanTarget = collectFilesToScan();
const eligibleFiles = new Set(scanTarget.files);

function isEligibleFile(relPath) {
  return eligibleFiles.has(relPath);
}

function readEligibleText(relPath) {
  if (!isEligibleFile(relPath)) return null;
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function assertHttpsUrl(val, relPath, fieldLabel) {
  if (typeof val !== 'string') {
    fail(`E_URL_TYPE (${fieldLabel})`, relPath);
    return;
  }
  let parsed;
  try {
    parsed = new URL(val);
  } catch {
    fail(`E_URL_INVALID (${fieldLabel})`, relPath);
    return;
  }
  if (parsed.protocol !== 'https:') {
    fail(`E_URL_SCHEME (${fieldLabel})`, relPath);
  }
}

function checkMcpManifest(relPath, { mode }) {
  const raw = readEligibleText(relPath);
  if (raw === null) return;
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    fail('E_MANIFEST_INVALID_JSON', relPath);
    return;
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    fail('E_MANIFEST_NOT_OBJECT', relPath);
    return;
  }
  if (obj.$schema !== EXPECTED_MCP_SCHEMA) {
    fail('E_MANIFEST_SCHEMA_MISMATCH', relPath);
  }
  if (typeof obj.name !== 'string' || obj.name.length < 3 || obj.name.length > 200 || !NAME_RE.test(obj.name)) {
    fail('E_MANIFEST_NAME_INVALID', relPath);
  }
  if (typeof obj.title !== 'string' || obj.title.length < 1 || obj.title.length > 100) {
    fail('E_MANIFEST_TITLE_LENGTH', relPath);
  }
  if (typeof obj.description !== 'string' || obj.description.length < 1 || obj.description.length > 100) {
    fail('E_MANIFEST_DESCRIPTION_LENGTH', relPath);
  }
  if (typeof obj.version !== 'string' || !EXACT_SEMVER_RE.test(obj.version)) {
    fail('E_MANIFEST_VERSION_INVALID', relPath);
  }
  if (obj.websiteUrl !== undefined) {
    assertHttpsUrl(obj.websiteUrl, relPath, 'websiteUrl');
  }
  if (!obj.repository || obj.repository.source !== 'github' || obj.repository.url !== 'https://github.com/yeseoksong/sheetpress-mcp') {
    fail('E_MANIFEST_REPOSITORY_MISMATCH', relPath);
  }
  if (Array.isArray(obj.icons)) {
    for (const [idx, icon] of obj.icons.entries()) {
      assertHttpsUrl(icon?.src, relPath, `icons[${idx}].src`);
    }
  }
  if (!Array.isArray(obj.remotes) || obj.remotes.length === 0) {
    fail('E_MANIFEST_REMOTES_EMPTY', relPath);
  } else {
    for (const [idx, r] of obj.remotes.entries()) {
      if (r?.type !== 'streamable-http' && r?.type !== 'sse') {
        fail(`E_MANIFEST_REMOTE_TYPE (remotes[${idx}])`, relPath);
      }
      assertHttpsUrl(r?.url, relPath, `remotes[${idx}].url`);
    }
  }

  const requirePackages = mode === 'staged_with_npm' || Array.isArray(obj.packages);
  if (requirePackages) {
    if (!Array.isArray(obj.packages) || obj.packages.length === 0) {
      fail('E_MANIFEST_PACKAGES_EMPTY', relPath);
    } else {
      for (const [idx, p] of obj.packages.entries()) {
        if (!p?.registryType || !p?.identifier || !p?.transport?.type) {
          fail(`E_MANIFEST_PACKAGE_FIELDS (packages[${idx}])`, relPath);
        }
        if (typeof p?.version !== 'string' || !EXACT_SEMVER_RE.test(p.version)) {
          fail(`E_MANIFEST_PACKAGE_VERSION (packages[${idx}])`, relPath);
        } else if (p.version !== obj.version) {
          fail(`E_MANIFEST_PACKAGE_VERSION_MISMATCH (packages[${idx}])`, relPath);
        }
      }
    }
    if (mode === 'root' && isEligibleFile('Dockerfile') && typeof obj.version === 'string' && EXACT_SEMVER_RE.test(obj.version)) {
      const docker = readEligibleText('Dockerfile');
      if (docker !== null && !docker.includes(`@sheetpress/mcp@${obj.version}`)) {
        fail('E_DOCKERFILE_VERSION_MISMATCH', 'Dockerfile');
      }
    }
  }
}

// 1. Required files (existence, non-symlink, inside root, and git-tracked when inside a git repo)
for (const rel of REQUIRED_FILES) {
  if (!isEligibleFile(rel)) {
    const full = path.join(ROOT, rel);
    if (!fs.existsSync(full)) {
      fail('E_REQUIRED_FILE_MISSING', rel);
    } else if (scanTarget.trackedSet && !scanTarget.trackedSet.has(rel)) {
      fail('E_REQUIRED_FILE_UNTRACKED', rel);
    } else {
      fail('E_REQUIRED_FILE_INELIGIBLE', rel);
    }
  }
}

// 2. Manifest checks (eligible files only)
checkMcpManifest('server.json', { mode: 'root' });
checkMcpManifest('manifests/server.with-npm.json', { mode: 'staged_with_npm' });

// 3. Glama manifest (eligible file only)
const glamaRaw = readEligibleText('glama.json');
if (glamaRaw !== null) {
  try {
    const glama = JSON.parse(glamaRaw);
    if (!glama || typeof glama !== 'object' || Array.isArray(glama)) {
      fail('E_GLAMA_NOT_OBJECT', 'glama.json');
    } else {
      if (glama.$schema !== EXPECTED_GLAMA_SCHEMA) {
        fail('E_GLAMA_SCHEMA_MISMATCH', 'glama.json');
      }
      if (!Array.isArray(glama.maintainers) || glama.maintainers.length === 0) {
        fail('E_GLAMA_MAINTAINERS_EMPTY', 'glama.json');
      } else {
        const seen = new Set();
        for (const m of glama.maintainers) {
          if (typeof m !== 'string' || !m.trim()) fail('E_GLAMA_MAINTAINER_INVALID', 'glama.json');
          else if (seen.has(m)) fail('E_GLAMA_MAINTAINER_DUPLICATE', 'glama.json');
          else seen.add(m);
        }
      }
    }
  } catch {
    fail('E_GLAMA_INVALID_JSON', 'glama.json');
  }
}

// 4. Smithery manifest (eligible file only)
const smitheryRaw = readEligibleText('smithery.yaml');
if (smitheryRaw !== null) {
  const requiredTokens = [
    ['RUNTIME', 'runtime: node'],
    ['START_COMMAND', 'startCommand:'],
    ['STDIO_TYPE', 'type: stdio'],
    ['CONFIG_SCHEMA', 'configSchema:'],
    ['COMMAND_FN', 'commandFunction:'],
    ['PKG_REF', '@sheetpress/mcp'],
    ['EXAMPLE_CONFIG', 'exampleConfig:'],
  ];
  for (const [tokenId, token] of requiredTokens) {
    if (!smitheryRaw.includes(token)) {
      fail(`E_SMITHERY_MISSING_${tokenId}`, 'smithery.yaml');
    }
  }
}

// 5. Examples checks (eligible files only)
for (const pdfRel of ['examples/invoice-classic.pdf', 'examples/executive-brief-modern.pdf']) {
  if (!isEligibleFile(pdfRel)) continue;
  const buf = fs.readFileSync(path.join(ROOT, pdfRel));
  if (buf.byteLength <= 10000) {
    fail(`E_PDF_TOO_SMALL (bytes=${buf.byteLength})`, pdfRel);
  }
  const magic = buf.subarray(0, 5).toString('ascii');
  if (magic !== '%PDF-') {
    fail('E_PDF_MAGIC_INVALID', pdfRel);
  }
}
const auditJsonRaw = readEligibleText('examples/invoice-audit.json');
if (auditJsonRaw !== null) {
  try {
    const parsed = JSON.parse(auditJsonRaw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      fail('E_AUDIT_JSON_NOT_OBJECT', 'examples/invoice-audit.json');
    }
  } catch {
    fail('E_AUDIT_JSON_INVALID', 'examples/invoice-audit.json');
  }
}

const n8nWorkflowRel = 'examples/workflows/n8n-invoice-audit-and-pdf.json';
const n8nWorkflowRaw = readEligibleText(n8nWorkflowRel);
if (n8nWorkflowRaw !== null) {
  try {
    const wf = JSON.parse(n8nWorkflowRaw);
    if (!wf || typeof wf !== 'object' || Array.isArray(wf) || !Array.isArray(wf.nodes) || wf.nodes.length < 3 || !wf.connections || typeof wf.connections !== 'object') {
      fail('E_N8N_WORKFLOW_SHAPE', n8nWorkflowRel);
    } else {
      let httpCount = 0;
      for (const node of wf.nodes) {
        if (node?.type === 'n8n-nodes-base.httpRequest') {
          httpCount += 1;
          const u = String(node?.parameters?.url || '');
          if (!u.startsWith('https://mcp.usesheetpress.com/v1/tools/')) {
            fail('E_N8N_WORKFLOW_URL', n8nWorkflowRel);
          }
        }
      }
      if (httpCount < 2) {
        fail('E_N8N_WORKFLOW_HTTP_NODES', n8nWorkflowRel);
      }
    }
  } catch {
    fail('E_N8N_WORKFLOW_INVALID_JSON', n8nWorkflowRel);
  }
}

// 6. Privacy, secret & OS emoji scan across ALL eligible files (PDFs checked via raw-byte/latin1 scan only)
let pdfScannedCount = 0;
let textScannedCount = 0;
for (const rel of scanTarget.files) {
  const full = path.join(ROOT, rel);
  const isPdf = rel.toLowerCase().endsWith('.pdf');
  const content = isPdf ? fs.readFileSync(full).toString('latin1') : fs.readFileSync(full, 'utf8');
  if (isPdf) pdfScannedCount++;
  else textScannedCount++;

  for (const rule of SECRET_RULES) {
    if (rule.re.test(content)) fail(`E_FORBIDDEN_${rule.id}`, rel);
  }
  for (const rule of LEAK_RULES) {
    if (rule.re.test(content)) fail(`E_FORBIDDEN_${rule.id}`, rel);
  }
  if (!isPdf) {
    const match = content.match(EMOJI_RE);
    if (match) {
      const cp = match[0].codePointAt(0)?.toString(16).toUpperCase() || 'UNKNOWN';
      fail(`E_FORBIDDEN_EMOJI (U+${cp})`, rel);
    }
  }
}

if (errors.length > 0) {
  process.stderr.write(`[LISTING VERIFY FAIL] ${errors.length} issue(s):\n`);
  for (const e of errors) process.stderr.write(`  - ${e}\n`);
  process.exit(1);
}

process.stdout.write(
  `[LISTING VERIFY PASS] ${REQUIRED_FILES.length} required files ok (${scanTarget.mode}); scanned ${textScannedCount} text + ${pdfScannedCount} raw-byte pdf file(s) with ${LEAK_RULES.length} dynamic leak rules; 0 secrets, 0 leaks, 0 emojis.\n`
);
