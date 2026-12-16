#!/usr/bin/env node
// Local offline fast lane for YonBIP 高级版 / NC Cloud baselines.
// Mirrors the local config-sync lane pattern: zero browser calls for status, lookup, diff and plan.
// Usage:
//   node scripts/ncc-local-lane.mjs status [--data-dir DIR] [--host HOST]
//   node scripts/ncc-local-lane.mjs lookup --host HOST --kind KIND [--scope SCOPE] [--query KW] [--codes a,b]
//   node scripts/ncc-local-lane.mjs diff   --host HOST --kind KIND [--scope SCOPE] [--allow k1,k2]
//   node scripts/ncc-local-lane.mjs plan   --host HOST --request FILE [--out FILE] [--max-age-minutes 1440]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const baseline = require('../src/ncc-baseline.js');

function parseArgs(argv) {
  const cmd = argv[0];
  const opts = {};
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq > 0) {
      opts[token.slice(2, eq)] = token.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      opts[token.slice(2)] = argv[++i];
    } else {
      opts[token.slice(2)] = true;
    }
  }
  return { cmd, opts };
}

function splitCsv(value) {
  if (!value || typeof value !== 'string') return undefined;
  return value.split(',').map(s => s.trim()).filter(Boolean);
}

function usage() {
  console.error('Usage: node scripts/ncc-local-lane.mjs <status|lookup|diff|plan> [--data-dir DIR] [--host HOST] ...');
  process.exit(2);
}

const { cmd, opts } = parseArgs(process.argv.slice(2));
if (!cmd || opts.help) usage();

const dataDir = path.resolve(opts['data-dir'] || process.env.BROWSER_AI_DATA_DIR || path.join(os.homedir(), '.browser-ai'));

if (cmd === 'status') {
  const out = opts.host
    ? baseline.readBaseline(dataDir, {
      host: opts.host,
      kind: 'manifest',
      maxAgeMinutes: opts['max-age-minutes'] ? Number(opts['max-age-minutes']) : undefined
    })
    : { dataDir, hosts: baseline.listHosts(dataDir) };
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

if (!opts.host) {
  console.error('Missing required --host');
  process.exit(2);
}

if (cmd === 'lookup') {
  if (!opts.kind) { console.error('Missing required --kind'); process.exit(2); }
  const out = baseline.readBaseline(dataDir, {
    host: opts.host,
    kind: opts.kind,
    scopeKey: opts.scope,
    keyword: opts.query,
    codes: splitCsv(opts.codes),
    maxRows: opts['max-rows'] ? Number(opts['max-rows']) : 50,
    maxAgeMinutes: opts['max-age-minutes'] ? Number(opts['max-age-minutes']) : undefined
  });
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.found ? 0 : 1);
}

if (cmd === 'diff') {
  if (!opts.kind) { console.error('Missing required --kind'); process.exit(2); }
  const out = baseline.diffBaseline(dataDir, {
    host: opts.host,
    kind: opts.kind,
    scopeKey: opts.scope,
    allowedKeys: splitCsv(opts.allow)
  });
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
}

if (cmd === 'plan') {
  if (!opts.request) { console.error('Missing required --request <file.json>'); process.exit(2); }
  const raw = JSON.parse(fs.readFileSync(path.resolve(opts.request), 'utf8'));
  const changes = Array.isArray(raw) ? raw : (raw.changes || []);
  const out = baseline.planFromBaseline(dataDir, {
    host: opts.host,
    changes,
    maxAgeMinutes: opts['max-age-minutes'] ? Number(opts['max-age-minutes']) : 1440
  });
  if (opts.out) {
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(path.resolve(opts.out), JSON.stringify(out, null, 2) + '\n', 'utf8');
  }
  console.log(JSON.stringify(out, null, 2));
  process.exit(out.ok ? 0 : 1);
}

usage();
