'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const script = path.join(__dirname, '../scripts/export-run-evidence.mjs');
const api = import('../scripts/export-run-evidence.mjs');
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const rows = file => fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'browser-evidence-export-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const db = path.join(directory, 'source.sqlite');
  const sqlite = new DatabaseSync(db);
  sqlite.exec(`CREATE TABLE entities (kind TEXT, id TEXT, json TEXT, PRIMARY KEY(kind,id));
    CREATE TABLE evidence (cursor INTEGER PRIMARY KEY, recordId TEXT, runId TEXT, executionId TEXT, kind TEXT, json TEXT);`);
  const entity = (kind, id, value) => sqlite.prepare('INSERT INTO entities VALUES (?,?,?)').run(kind, id, JSON.stringify(value));
  const evidence = (cursor, runId, value) => sqlite.prepare('INSERT INTO evidence VALUES (?,?,?,?,?,?)')
    .run(cursor, `record-${cursor}`, runId, value.executionId ?? null, value.kind ?? 'incident', JSON.stringify(value));
  return { directory, db, sqlite, entity, evidence, outputDir: path.join(directory, 'export') };
}

test('exports a stable scoped snapshot without changing its source and preserves long records', async t => {
  const { exportRunEvidence } = await api;
  const f = fixture(t), large = 'x'.repeat(22000);
  f.entity('run', 'selected', { runId: 'selected', state: 'active' });
  f.entity('run', 'other', { runId: 'other' });
  f.entity('execution', 'e2', { runId: 'selected', sequence: 2, result: large });
  f.entity('execution', 'e1', { runId: 'selected', sequence: 1 });
  f.entity('observation', 'o1', { runId: 'selected', sequence: 1, value: large });
  f.entity('execution', 'private-other', { runId: 'other', secretBusinessValue: 'OTHER_RUN_ONLY' });
  f.entity('memory', 'not-a-run-record', { runId: 'selected', value: 'MEMORY_EXCLUDED' });
  f.evidence(1, 'other', { runId: 'other', value: 'OTHER_RUN_ONLY' });
  f.evidence(2, 'selected', { runId: 'selected', payload: { large } });
  f.evidence(3, 'selected', { runId: 'selected', payload: { state: 'succeeded' } });
  f.sqlite.close();
  const before = digest(f.db), beforeFiles = fs.readdirSync(f.directory);
  const { manifest } = exportRunEvidence({ db: f.db, runIds: ['selected'], outputDir: f.outputDir });
  assert.equal(digest(f.db), before);
  assert.deepEqual(fs.readdirSync(f.directory).filter(name => name !== 'export'), beforeFiles);
  const exportedEntities = rows(path.join(f.outputDir, 'entities.jsonl'));
  assert.deepEqual(exportedEntities.map(r => r.id), ['selected', 'e1', 'e2', 'o1']);
  assert.equal(exportedEntities[2].record.result, large);
  assert.equal(rows(path.join(f.outputDir, 'evidence.jsonl'))[0].record.payload.large, large);
  for (const info of manifest.files) {
    const file = path.join(f.outputDir, info.name);
    assert.equal(digest(file), info.sha256);
    assert.equal(fs.statSync(file).size, info.bytes);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('OTHER_RUN_ONLY'));
    assert.ok(!fs.readFileSync(file, 'utf8').includes('MEMORY_EXCLUDED'));
  }
  assert.equal(manifest.projection.truncation, false);
  assert.deepEqual(manifest.coverage.perRun[0].entities, { run: 1, execution: 2, observation: 1 });
  assert.equal(manifest.coverage.perRun[0].evidence, 2);
  assert.match(manifest.coverage.gaps[1], /caller tool-call\/result JSONL/);
});

test('multiple run IDs are sorted and deduplicated, and injection-shaped IDs remain values', async t => {
  const { exportRunEvidence } = await api;
  const f = fixture(t), unusual = "x' OR 1=1 --";
  for (const id of ['z-run', unusual, 'unselected']) f.entity('run', id, { runId: id });
  f.entity('execution', 'quoted', { runId: unusual });
  f.sqlite.close();
  const { manifest } = exportRunEvidence({ db: f.db, runIds: ['z-run', unusual, 'z-run'], outputDir: f.outputDir });
  assert.deepEqual(manifest.runIds, [unusual, 'z-run']);
  assert.deepEqual(rows(path.join(f.outputDir, 'entities.jsonl')).map(r => r.id), [unusual, 'quoted', 'z-run']);
  assert.deepEqual(manifest.queries.entities.parameters, [[unusual, unusual], ['z-run', 'z-run']]);
});

test('redacts structured, serialized and inline credentials without erasing IDs or counts', async () => {
  const { credentialProjection } = await api;
  const original = {
    requestId: 'request-123', runId: 'run-123', token_count: 12,
    authorization: 'Bearer FAKE_HEADER', nested: { password: 'FAKE_PASSWORD', access_token: 'FAKE_ACCESS' },
    serialized: JSON.stringify({ output: JSON.stringify({ refresh_token: 'FAKE_REFRESH' }), ok: true }),
    headers: [{ name: 'Cookie', value: 'FAKE_COOKIE' }, { name: 'Accept', value: 'application/json' }],
    messages: ['refresh_token=FAKE_QUERY&runId=run-123', 'Authorization: Bearer FAKE_AUTH',
      'Bearer FAKE_BEARER', 'https://fake-user:FAKE_URL_PASSWORD@example.test/a',
      'log {"password":"FAKE_JSON_FRAGMENT","ok":true}',
      '-----BEGIN PRIVATE KEY-----\nFAKE_PRIVATE_KEY\n-----END PRIVATE KEY-----',
      'Basic FAKE_BASIC', 'session_key=FAKE_SESSION'],
    plain: 'x'.repeat(18000)
  };
  const counts = { fields: 0, textValues: 0 }, clean = credentialProjection(original, counts);
  assert.ok(!JSON.stringify(clean).includes('FAKE_'));
  assert.equal(clean.requestId, original.requestId);
  assert.equal(clean.token_count, 12);
  assert.equal(clean.plain, original.plain);
  assert.equal(clean.headers[1].value, 'application/json');
  assert.equal(JSON.parse(JSON.parse(clean.serialized).output).refresh_token, '[REDACTED]');
  assert.ok(counts.fields > 0 && counts.textValues > 0);
  assert.equal(original.nested.password, 'FAKE_PASSWORD', 'the projection does not mutate input');
});

test('missing runs and malformed schemas fail before creating output', async t => {
  const { exportRunEvidence } = await api;
  const f = fixture(t);
  f.entity('run', 'present', { runId: 'present' });
  f.sqlite.close();
  assert.throws(() => exportRunEvidence({ db: f.db, runIds: ['present', 'missing'], outputDir: f.outputDir }),
    e => e.code === 'RUN_NOT_FOUND');
  assert.equal(fs.existsSync(f.outputDir), false);
  const empty = path.join(f.directory, 'empty.sqlite');
  new DatabaseSync(empty).close();
  assert.throws(() => exportRunEvidence({ db: empty, runIds: ['present'], outputDir: f.outputDir }),
    e => e.code === 'INVALID_DATABASE');
  assert.equal(fs.existsSync(f.outputDir), false);
});

test('read-only export includes committed WAL rows without checkpointing or modifying source bytes', async t => {
  const { exportRunEvidence } = await api;
  const f = fixture(t);
  f.sqlite.exec('PRAGMA journal_mode = WAL;');
  f.entity('run', 'live', { runId: 'live' });
  f.evidence(1, 'live', { runId: 'live', payload: { status: 'committed-in-WAL' } });
  const beforeDb = digest(f.db), beforeWal = digest(`${f.db}-wal`);
  try {
    exportRunEvidence({ db: f.db, runIds: ['live'], outputDir: f.outputDir });
    assert.equal(digest(f.db), beforeDb);
    assert.equal(digest(`${f.db}-wal`), beforeWal);
    assert.equal(rows(path.join(f.outputDir, 'evidence.jsonl'))[0].record.payload.status, 'committed-in-WAL');
  } finally { f.sqlite.close(); }
});

test('existing output is not overwritten and a malformed row cleans up only its own files', async t => {
  const { exportRunEvidence } = await api;
  const f = fixture(t);
  f.entity('run', 'present', { runId: 'present' });
  f.sqlite.prepare('INSERT INTO evidence VALUES (1,?,?,?,?,?)').run('bad', 'present', null, 'incident', '{broken');
  f.sqlite.close();
  fs.mkdirSync(f.outputDir);
  const marker = path.join(f.outputDir, 'keep.txt');
  fs.writeFileSync(marker, 'keep');
  assert.throws(() => exportRunEvidence({ db: f.db, runIds: ['present'], outputDir: f.outputDir }),
    e => e.code === 'OUTPUT_EXISTS');
  assert.equal(fs.readFileSync(marker, 'utf8'), 'keep');
  const fresh = path.join(f.directory, 'fresh');
  assert.throws(() => exportRunEvidence({ db: f.db, runIds: ['present'], outputDir: fresh }), SyntaxError);
  assert.equal(fs.existsSync(fresh), false);
});

test('CLI uses only explicit inputs, exports successfully, and rejects unknown flags', t => {
  const f = fixture(t);
  f.entity('run', 'present', { runId: 'present' });
  f.sqlite.close();
  const result = spawnSync(process.execPath, [script, '--db', f.db, '--run-id', 'present', '--output-dir', f.outputDir], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).runIds, ['present']);
  const invalid = spawnSync(process.execPath, [script, '--scan-home'], { encoding: 'utf8' });
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /INVALID_ARGUMENTS/);
  assert.ok(fs.existsSync(path.join(f.outputDir, 'manifest.json')));
});
