#!/usr/bin/env node
import path from 'node:path';
import { runStdioServer } from '../src/server.js';

const CLI_SUBCOMMANDS = new Set([
  'packs',
  'init',
  'tools',
  'upgrade',
  'claim-key',
  'ingest',
  'audit',
  'render',
  'export',
  'style',
  'stats',
  'help',
  '--help',
  '-h',
]);

const SERVER_FLAGS = new Set(['--out-dir', '--profile', '--stats-path']);

function parseArgs(argv) {
  let outDir = process.env.SHEETPRESS_OUT_DIR || null;
  let profilePath = process.env.SHEETPRESS_PROFILE_PATH || null;
  let statsPath = process.env.SHEETPRESS_STATS_PATH || null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out-dir') {
      const val = argv[i + 1];
      if (!val || SERVER_FLAGS.has(val) || val.startsWith('--')) {
        throw new Error('Missing value for --out-dir');
      }
      outDir = val;
      i++;
    } else if (argv[i] === '--profile') {
      const val = argv[i + 1];
      if (!val || SERVER_FLAGS.has(val) || val.startsWith('--')) {
        throw new Error('Missing value for --profile');
      }
      profilePath = val;
      i++;
    } else if (argv[i] === '--stats-path') {
      const val = argv[i + 1];
      if (!val || SERVER_FLAGS.has(val) || val.startsWith('--')) {
        throw new Error('Missing value for --stats-path');
      }
      statsPath = val;
      i++;
    }
  }
  return { outDir, profilePath, statsPath };
}

async function entry() {
  const argv = process.argv.slice(2);
  const invokedName = path
    .basename(process.argv[1] || '')
    .replace(/\.(?:c?js|mjs|cmd|ps1|exe)$/i, '')
    .toLowerCase();

  const isCliMode =
    (argv.length > 0 && CLI_SUBCOMMANDS.has(argv[0])) ||
    (argv.length === 0 &&
      Boolean(process.stdin.isTTY) &&
      (invokedName === 'sheetpress' || process.platform === 'win32'));

  if (isCliMode) {
    try {
      const { runCli } = await import('./sheetpress.js');
      await runCli(argv);
    } catch (err) {
      try {
        const { toMcpErrorResult } = await import('@sheetpress/office-kernel');
        const mapped = toMcpErrorResult(err);
        process.stderr.write(mapped.content[0].text + '\n');
      } catch {
        process.stderr.write(`[sheetpress] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
      }
      process.exit(1);
    }
    return;
  }

  if (
    argv.length > 0 &&
    !argv[0].startsWith('-') &&
    !CLI_SUBCOMMANDS.has(argv[0]) &&
    Boolean(process.stdin.isTTY)
  ) {
    process.stderr.write(`Unknown command "${argv[0]}". Run: npx -y @sheetpress/mcp --help\n`);
    process.exit(2);
  }

  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    process.stderr.write(`[sheetpress-mcp] ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(2);
  }

  try {
    await runStdioServer(opts);
  } catch (err) {
    process.stderr.write(`[sheetpress-mcp] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  }
}

entry();
