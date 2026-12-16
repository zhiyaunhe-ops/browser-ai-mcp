#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const fail = (code, message) => Object.assign(new Error(message), { code });
const SQL = Object.freeze({
  run: "SELECT id FROM entities WHERE kind = 'run' AND id = ?",
  entities: `SELECT kind, id, json FROM entities
    WHERE (kind = 'run' AND id = ?)
       OR (kind IN ('execution', 'observation') AND json_extract(json, '$.runId') = ?)
    ORDER BY CASE kind WHEN 'run' THEN 0 WHEN 'execution' THEN 1 ELSE 2 END,
             json_extract(json, '$.sequence'), id`,
  evidence: `SELECT cursor, recordId, runId, executionId, kind, json FROM evidence
    WHERE runId = ? ORDER BY cursor`
});
const SECRET_KEYS = new Set(['password', 'passwd', 'secret', 'clientsecret', 'apikey',
  'token', 'accesstoken', 'refreshtoken', 'sessiontoken', 'authtoken', 'idtoken',
  'authorization', 'proxyauthorization', 'cookie', 'setcookie', 'credential',
  'credentials', 'privatekey', 'sessionkey', 'jsessionid', 'yhtaccesstoken']);
const secretKey = key => SECRET_KEYS.has(String(key).toLowerCase().replace(/[-_\s]/g, ''));
const secretName = '(?:password|passwd|secret|client[_-]?secret|(?:api|private|session)[_-]?key|(?:access|refresh|session|auth|id)[_-]?token|token|jsessionid|yht_access_token)';
const assignments = new RegExp(`(\\b${secretName}\\b["']?\\s*[:=]\\s*)(?:"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|[^\\s&;,"'<>]+)`, 'gi');

// Preserve structure without payload truncation. This is a credential projection, not a
// byte-for-byte copy or a general personal-data scrubber.
export function credentialProjection(value, counts = { fields: 0, textValues: 0 }) {
  if (Array.isArray(value)) return value.map(item => credentialProjection(item, counts));
  if (value && typeof value === 'object') {
    const header = secretKey(value.name ?? value.key ?? '');
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      if (secretKey(key) || header && key === 'value') {
        counts.fields++;
        return [key, '[REDACTED]'];
      }
      return [key, credentialProjection(item, counts)];
    }));
  }
  if (typeof value !== 'string') return value;
  const start = counts.fields + counts.textValues;
  if (/^\s*[\[{\"]/.test(value)) {
    try {
      const parsed = JSON.parse(value);
      const clean = credentialProjection(parsed, counts);
      if (counts.fields + counts.textValues !== start) return JSON.stringify(clean);
    } catch { /* Non-JSON strings can still carry inline credentials. */ }
  }
  const replace = (_match, prefix) => { counts.textValues++; return `${prefix}[REDACTED]`; };
  return value
    .replace(/(\b(?:authorization|proxy-authorization)["']?\s*[:=]\s*["']?)(?:Bearer\s+|Basic\s+)?[^\r\n,"']+/gi, replace)
    .replace(/(\b(?:cookie|set-cookie)["']?\s*[:=]\s*["']?)[^\r\n]+/gi, replace)
    .replace(/(\b(?:Bearer|Basic)\s+)[A-Za-z0-9._~+\/-]+=*/gi, replace)
    .replace(/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z]+ )?PRIVATE KEY-----/g, () => {
      counts.textValues++; return '[REDACTED PRIVATE KEY]';
    })
    .replace(assignments, replace)
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, (_match, prefix) => {
      counts.textValues++; return `${prefix}[REDACTED]@`;
    });
}

function writer(file) {
  const fd = fs.openSync(file, 'wx', 0o600);
  const hash = crypto.createHash('sha256');
  let rows = 0, bytes = 0, closed = false;
  return {
    write(row) {
      const buffer = Buffer.from(`${JSON.stringify(row)}\n`);
      fs.writeFileSync(fd, buffer);
      hash.update(buffer);
      rows++; bytes += buffer.length;
    },
    finish() {
      if (!closed) { fs.closeSync(fd); closed = true; }
      return { name: path.basename(file), rows, bytes, sha256: hash.digest('hex') };
    },
    close() { if (!closed) { fs.closeSync(fd); closed = true; } }
  };
}

export function exportRunEvidence({ db, runIds, outputDir }) {
  if (typeof db !== 'string' || !db.trim() || typeof outputDir !== 'string' || !outputDir.trim()
      || !Array.isArray(runIds) || !runIds.length
      || runIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw fail('INVALID_ARGUMENTS', 'Provide --db FILE, at least one --run-id ID and --output-dir NEW_DIRECTORY.');
  }
  const ids = [...new Set(runIds)].sort();
  const source = path.resolve(db), destination = path.resolve(outputDir);
  if (fs.existsSync(destination)) throw fail('OUTPUT_EXISTS', 'The output directory must not already exist.');
  if (!fs.statSync(source).isFile()) throw fail('INVALID_DATABASE', '--db must name an existing SQLite file.');
  const sqlite = new DatabaseSync(source, { readOnly: true, enableExtension: false });
  const outputs = [], streams = [];
  let directoryCreated = false, transaction = false;
  try {
    sqlite.exec('PRAGMA query_only = ON; BEGIN;');
    transaction = true;
    // The first SELECT fixes one snapshot for all requested runs and both files.
    for (const table of ['entities', 'evidence']) {
      if (!sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)) {
        throw fail('INVALID_DATABASE', `Required table is missing: ${table}`);
      }
    }
    const findRun = sqlite.prepare(SQL.run);
    for (const id of ids) if (!findRun.get(id)) throw fail('RUN_NOT_FOUND', `Run not found: ${id}`);
    const entities = sqlite.prepare(SQL.entities), evidence = sqlite.prepare(SQL.evidence);
    // No recursive mkdir: callers explicitly choose an existing destination parent.
    fs.mkdirSync(destination, { mode: 0o700 });
    directoryCreated = true;
    const open = name => {
      const file = path.join(destination, name);
      const stream = writer(file); outputs.push(file); streams.push(stream); return stream;
    };
    const entityFile = open('entities.jsonl'), evidenceFile = open('evidence.jsonl');
    const redactions = { fields: 0, textValues: 0 }, perRun = [];
    for (const runId of ids) {
      const counts = { runId, entities: { run: 0, execution: 0, observation: 0 }, evidence: 0,
        firstEvidenceCursor: null, lastEvidenceCursor: null };
      for (const row of entities.iterate(runId, runId)) {
        const record = credentialProjection(JSON.parse(row.json), redactions);
        entityFile.write({ kind: row.kind, id: row.id, runId, record });
        counts.entities[row.kind]++;
      }
      for (const row of evidence.iterate(runId)) {
        const { json, ...columns } = row;
        evidenceFile.write({ ...columns, record: credentialProjection(JSON.parse(json), redactions) });
        counts.evidence++;
        counts.firstEvidenceCursor ??= row.cursor;
        counts.lastEvidenceCursor = row.cursor;
      }
      perRun.push(counts);
    }
    const files = [entityFile.finish(), evidenceFile.finish()];
    sqlite.exec('COMMIT;'); transaction = false;
    const manifest = {
      schema: 'browser-ai.run-evidence-export.v1', createdAt: new Date().toISOString(),
      source: { database: source, readOnly: true, queryOnly: true, snapshot: 'single SQLite read transaction' },
      runIds: ids, projection: { credentialRedaction: true, truncation: false, ...redactions,
        description: 'Parsed JSON records with credential values replaced. JSON whitespace and escaping may change. Personal and business content is retained.' },
      queries: { run: { sql: SQL.run, parameters: ids.map(id => [id]) },
        entities: { sql: SQL.entities, parameters: ids.map(id => [id, id]) },
        evidence: { sql: SQL.evidence, parameters: ids.map(id => [id]) } },
      coverage: { completeForSelectedStoredRows: true, perRun,
        gaps: ['Only stored entities and evidence for the selected run IDs are included.',
          'Schema validation and pre-execution tool rejections may not be stored by the server; obtain caller tool-call/result JSONL separately.',
          'This export cannot restore evidence that was absent or truncated before storage, and does not copy referenced artifact files.'] },
      files
    };
    const manifestPath = path.join(destination, 'manifest.json');
    const manifestFd = fs.openSync(manifestPath, 'wx', 0o600);
    outputs.push(manifestPath);
    try { fs.writeFileSync(manifestFd, `${JSON.stringify(manifest, null, 2)}\n`); }
    finally { fs.closeSync(manifestFd); }
    return { outputDir: destination, manifest };
  } catch (error) {
    for (const stream of streams) stream.close();
    if (transaction) { try { sqlite.exec('ROLLBACK;'); } catch { /* Preserve original error. */ } }
    // Remove only files created by this invocation; never recursively delete a target.
    for (const file of outputs) { try { fs.unlinkSync(file); } catch { /* Preserve original error. */ } }
    if (directoryCreated) { try { fs.rmdirSync(destination); } catch { /* Do not remove unrelated files. */ } }
    throw error;
  } finally { sqlite.close(); }
}

export function main(argv = process.argv.slice(2)) {
  const options = { runIds: [] };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const key = { '--db': 'db', '--run-id': 'runIds', '--output-dir': 'outputDir' }[flag];
    if (!key || !argv[i + 1] || argv[i + 1].startsWith('--') || key !== 'runIds' && options[key]) {
      throw fail('INVALID_ARGUMENTS', 'Usage: node scripts/export-run-evidence.mjs --db FILE --run-id ID [--run-id ID] --output-dir NEW_DIRECTORY');
    }
    if (key === 'runIds') options.runIds.push(argv[++i]); else options[key] = argv[++i];
  }
  const result = exportRunEvidence(options);
  process.stdout.write(`${JSON.stringify({ outputDir: result.outputDir, runIds: result.manifest.runIds,
    files: result.manifest.files })}\n`);
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); }
  catch (error) {
    process.stderr.write(`${JSON.stringify({ code: error.code || 'EXPORT_FAILED', error: error.message })}\n`);
    process.exitCode = 1;
  }
}
