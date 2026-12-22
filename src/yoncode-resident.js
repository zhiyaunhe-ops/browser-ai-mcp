'use strict';

// One Windows user, one Browser AI host. Only the authenticated stdio
// channel crosses the pipe; no TCP listener, request replay or shared MCP IDs.
const net = require('node:net');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHmac, timingSafeEqual, createCipheriv, createDecipheriv } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');

const directory = path.resolve(process.env.BROWSER_AI_DATA_DIR || path.join(os.homedir(), '.browser-ai'));
const privateDir = path.join(directory, 'yoncode-ipc');
const keyFile = path.join(privateDir, 'ipc.key');
const VERSION = 64;
const residentRoles = new Map([
  ['--tools execution --yoncode', 'yoncode'], ['--tools execution --dsh', 'dsh'],
  ['--tools execution', 'execution'], ['--tools review', 'review']
]);

function installKey() {
  if (fs.existsSync(keyFile)) return;
  fs.mkdirSync(directory, { recursive: true });
  const stage = fs.mkdtempSync(privateDir + '-');
  try {
    const system = path.join(process.env.SystemRoot, 'System32');
    const options = { windowsHide: true, encoding: 'utf8' };
    const sid = execFileSync(path.join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], options)
      .match(/S-1-[\d-]+/)[0];
    execFileSync(path.join(system, 'icacls.exe'), [stage, '/inheritance:r', '/grant:r', '*' + sid + ':(OI)(CI)F'], options);
    fs.writeFileSync(path.join(stage, 'ipc.key'), randomBytes(32), { flag: 'wx' });
    try { fs.renameSync(stage, privateDir); }
    catch (error) { if (!fs.existsSync(keyFile)) throw error; } // Another client installed it.
  } finally {
    fs.rmSync(stage, { force: true, recursive: true });
  }
}

function channel(previous = false) {
  const key = fs.readFileSync(keyFile);
  if (key.length !== 32) throw new Error('Invalid Browser AI IPC key');
  const mac = (...parts) => {
    const h = createHmac('sha256', key);
    for (const part of parts) h.update(part);
    return h.digest();
  };
  const pipeTag = previous === true ? 'yoncode' : 'browser-ai-' + (previous || 'v' + VERSION);
  const pipe = '\\\\.\\pipe\\browser-ai-' + mac(pipeTag, directory).toString('hex').slice(0, 32);
  const ego = process.env.BROWSER_AI_EGO_BIN;
  return { pipe, mac, scope: mac('scope', __dirname, ego ? path.resolve(ego).toLowerCase() : 'ego-browser') };
}

// Bind only the calling registration's settings, never the first launcher's
// full environment. In particular no .env contents are read by the bridge.
const common = ['BROWSER_AI_PROCEDURES_DIR', 'EGO_MEMO'];
const execution = [...common, 'BROWSER_AI_CLI_LOGIN_BINDING', 'BROWSER_AI_CONFIG_PROFILE', 'BROWSER_AI_ASP_MENU_SNAPSHOT',
  'BROWSER_AI_YONBUILDER_ROOT', 'BROWSER_AI_YONBUILDER_WORKSPACE', 'BROWSER_AI_PORTABLE_ROOT',
  'BROWSER_AI_LUBAN_EXE', 'BROWSER_AI_TARGET_TENANT_ID', 'BIP_CLI_CONFIG_DIR',
  'BROWSER_RELAY_PROXY_BASE_URL', 'BROWSER_RELAY_PROXY_SESSION_ID', 'EDGE_HTTP_PROXY_URL',
  'YONYOU_BRIDGE_TOKEN', 'YONCODE_VER', 'BIP_CLI_YONCODE_AUTO_LOGIN', 'YONCLAW_REQ_PROXY_BASE_URL'];
const settings = {
  yoncode: execution,
  execution, dsh: common,
  review: ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'YONCLAW_YONBUDDY_HOME', 'DSH_SESSIONS_ROOT', 'REVIEW_DB', 'TELEGRAM_REVIEW_DB']
};

function scoped(role, env) {
  if (!Object.hasOwn(settings, role)) throw new Error('Invalid Browser AI client role');
  return Object.fromEntries(settings[role].filter(k => typeof env[k] === 'string').map(k => [k, env[k]]));
}

function seal(mac, nonce, role) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', mac('registration', nonce), iv);
  const body = cipher.update(JSON.stringify({ role, env: scoped(role, process.env) }));
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]);
}

function unseal(mac, nonce, bytes) {
  const cipher = createDecipheriv('aes-256-gcm', mac('registration', nonce), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(-16));
  const { role, env } = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString());
  return { role, yoncode: role === 'yoncode', env: { ...process.env, ...scoped(role, env) } };
}

function read(socket, length) {
  return new Promise((resolve, reject) => {
    function detach() {
      socket.off('readable', ready);
      socket.off('close', ended);
      socket.off('end', ended);
    }
    function ended() { detach(); reject(new Error('Browser AI handshake closed')); }
    function ready() {
      const bytes = socket.read(length);
      if (bytes) { detach(); resolve(bytes); }
    }
    socket.on('readable', ready);
    socket.once('close', ended);
    socket.once('end', ended);
    ready();
  });
}

function handshakeTimeout(socket) {
  socket.setTimeout(30000, () => socket.destroy());
  socket.on('error', () => socket.destroy());
}

// Probe each predecessor once per host, not once per connection. Only a
// predecessor reporting ongoing work needs another authenticated idle check.
function retirePrevious(check, retry) {
  const watching = new Set();
  let scanned = false, legacy = false;
  async function visit(version) {
    watching.add(version);
    try {
      const state = await check(version);
      if (!state.draining) {
        retry(() => visit(version));
        return;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Previous Browser AI host retirement:', error.message);
    }
    watching.delete(version);
  }
  return {
    scan(role) {
      if (!scanned) {
        scanned = true;
        for (let n = VERSION - 1; n >= 2; n--) visit('v' + n);
      }
      if (!legacy && role === 'yoncode') {
        legacy = true;
        visit(true);
      }
    },
    get remaining() { return watching.size; }
  };
}

async function serve() {
  const { pipe, mac, scope } = channel();
  const { createService } = require('./service');
  const { createMcpServer } = require('./mcp');
  const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
  const { cleanupAfterHost } = require('./yoncode-space-cleanup');
  const { withClient } = require('./client-context');
  const { ScriptCache } = require('./script-cache');
  const caches = new Map();
  const byRole = {};
  const cleanups = new Set();
  const sessions = new Set();
  const previous = retirePrevious(async version => {
    const socket = await open(2, 'yoncode', version);
    socket.setTimeout(5000, () => socket.destroy());
    let reply = '';
    for await (const chunk of socket) reply += chunk;
    return JSON.parse(reply);
  }, callback => setTimeout(callback, 60000).unref());
  let host, ready, draining = false, connections = 0, handshakes = 0, cleanupErrors = 0;
  function schedule(_, runId) {
    if (!cleanups.has(runId)) {
      cleanups.add(runId);
      // Start after the surrounding ownership transaction commits.
      queueMicrotask(async () => {
        try { await cleanupAfterHost(host, runId); }
        catch { cleanupErrors++; }
        finally { cleanups.delete(runId); }
      });
    }
    return process.pid;
  }
  function status() {
    return { pid: process.pid, version: VERSION, connections, sessions: sessions.size, pending: host.pending.size,
      retiringHosts: previous.remaining, spaceStarts: host.spaceStarts.size,
      egoChildren: host.ego.children.size, spacesAwaitingCleanup: cleanups.size, cleanupErrors,
      pageResources: host.pageStats, byRole, uptimeSeconds: Math.floor(process.uptime()) };
  }
  async function accept(socket) {
    handshakeTimeout(socket);
    const nonce = randomBytes(32);
    socket.write(nonce);
    const hello = await read(socket, 67);
    const mode = hello[0];
    const header = hello.subarray(0, 35);
    const length = header.readUInt16LE(33);
    const registration = length ? await read(socket, length) : Buffer.alloc(0);
    const context = mode === 0 ? scope : Buffer.alloc(0);
    if (![0, 1, 2].includes(mode) || !timingSafeEqual(hello.subarray(35), mac('client', nonce, header, context, registration))) {
      return socket.destroy();
    }
    const client = mode ? null : unseal(mac, nonce, registration);
    if (client && client.role !== 'review') {
      // A review-only connection must not dispatch recovery or space cleanup.
      if (!ready) {
        for (const { id } of host.store.deferredSpaceCleanups()) host.ensureSpaceCleanupWorker(id);
        ready = host.recoverOrphans();
      }
      await ready;
    }
    if (draining || socket.destroyed) return socket.destroy();
    socket.write(mac('server', nonce, header, context, registration));
    if (mode !== 0) {
      const state = status();
      if (mode === 2 && handshakes === 1 && !state.sessions && !state.pending &&
          !state.egoChildren && !state.spacesAwaitingCleanup) {
        draining = true;
        listener.close(() => host.close());
      }
      return socket.end(JSON.stringify({ ...state, draining }));
    }
    socket.setTimeout(0);
    previous.scan(client.role);
    const proceduresDir = client.env.BROWSER_AI_PROCEDURES_DIR;
    if (proceduresDir !== undefined && !caches.has(proceduresDir)) caches.set(proceduresDir, new ScriptCache({ proceduresDir }));
    const service = createService({ sharedHost: host, clientContext: client, yoncodeCleanup: client.yoncode,
      scriptCache: caches.get(proceduresDir), waitMs: 4000 });
    const server = withClient(client, () => createMcpServer(service, client.role === 'review' ? 'review' : 'execution'));
    const transport = new StdioServerTransport(socket, socket);
    sessions.add(service);
    byRole[client.role] = (byRole[client.role] || 0) + 1;
    connections++;
    service.onIdleDisconnect = () => {
      service.close();
      sessions.delete(service);
      if (proceduresDir !== undefined && ![...sessions].some(s => s.scriptCache === service.scriptCache)) {
        caches.delete(proceduresDir);
      }
    };
    socket.once('close', () => {
      server.close().catch(() => {});
      service.clientGone = true;
      if (!service.activeCalls) service.onIdleDisconnect();
    });
    await server.connect(transport);
  }
  const listener = net.createServer(socket => {
    handshakes++;
    accept(socket).catch(() => socket.destroy()).finally(() => { handshakes--; });
  });
  listener.listen(pipe);
  try { await once(listener, 'listening'); }
  catch (error) {
    if (error.code === 'EADDRINUSE') return;
    throw error;
  }
  host = createService({ dataDir: directory, startCleanupWorker: schedule });
}

async function connect(pipe) {
  const socket = net.connect(pipe);
  await once(socket, 'connect');
  return socket;
}

async function authenticate(input, output, { mac, scope }, mode, role) {
  const nonce = await read(input, 32);
  const registration = mode ? Buffer.alloc(0) : seal(mac, nonce, role);
  const header = Buffer.concat([Buffer.from([mode]), randomBytes(32), Buffer.alloc(2)]);
  header.writeUInt16LE(registration.length, 33);
  const context = mode === 0 ? scope : Buffer.alloc(0);
  output.write(Buffer.concat([header, mac('client', nonce, header, context, registration), registration]));
  if (!timingSafeEqual(await read(input, 32), mac('server', nonce, header, context, registration))) {
    throw new Error('Browser AI service identity mismatch');
  }
}

async function open(mode = 0, role = 'yoncode', previous = false, start = mode === 0) {
  if (start) installKey();
  const target = channel(previous);
  const { pipe } = target;
  let socket;
  try { socket = await connect(pipe); }
  catch (error) {
    if (!start || error.code !== 'ENOENT') throw error;
    // Do not retain a launching agent's task-specific credentials or routing.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(BROWSER_AI_EGO_BIN|BROWSER_AI_DATA_DIR|APPDATA|LOCALAPPDATA|USERPROFILE|SystemRoot|windir|SystemDrive|ProgramFiles.*|CommonProgramFiles.*|HOMEDRIVE|HOMEPATH|TEMP|TMP|Path|PATHEXT|ComSpec|USERNAME|USERDOMAIN|COMPUTERNAME|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|PYTHONUTF8)$/i.test(key)));
    const child = spawn(process.execPath, ['--optimize-for-size', __filename, '--serve'], {
      cwd: __dirname, env, windowsHide: true, stdio: 'ignore', detached: true
    });
    await once(child, 'spawn');
    child.unref();
    const deadline = Date.now() + 30000;
    while (!socket) {
      await delay(50);
      try { socket = await connect(pipe); }
      catch (e) { if (e.code !== 'ENOENT' || Date.now() >= deadline) throw e; }
    }
  }
  handshakeTimeout(socket);
  try {
    await authenticate(socket, socket, target, mode, role);
    socket.setTimeout(0);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

// The optional native forwarder keeps the data pipe after this short-lived
// setup process exits. It sees only the same sealed frames as the host.
async function setup(role) {
  if (!role || process.platform !== 'win32') throw new Error('Unknown Windows stdio profile');
  const probe = await open(1, role, false, true);
  probe.resume();
  const target = channel();
  process.stdout.write(target.pipe + '\n');
  await authenticate(process.stdin, process.stdout, target, 0, role);
  process.stdin.pause();
}

async function bridge(role) {
  const socket = await open(0, role);
  // Reconnection is only for a new stdio lifetime. Never resend an uncertain call.
  socket.on('close', () => {
    process.stdin.unpipe(socket);
    process.stdin.pause();
    if (!process.stdin.readableEnded) process.exitCode = 1;
  });
  process.stdout.once('error', () => socket.destroy());
  process.stdin.pipe(socket).pipe(process.stdout);
}

// Only the operator's status command samples Windows processes. No sampler
// is spawned on the MCP path, in the resident loop or during a browser call.
function egoMemory() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return;
  const binary = path.join(process.env.LOCALAPPDATA, 'Programs/Yoncode/BrowserAI/resources-v1/ego-memory.exe');
  if (!fs.existsSync(binary)) return { status: 'not_installed' };
  try {
    const sample = execFileSync(binary, [], { windowsHide: true, timeout: 3000, encoding: 'utf8' });
    return JSON.parse(sample);
  } catch {
    return { status: 'unavailable' };
  }
}

module.exports = { bridge, open, residentRoles, retirePrevious, setup };
if (require.main === module) {
  (async () => {
    if (process.argv[2] === '--serve') return serve();
    const mode = { '--status': 1, '--stop-idle': 2 }[process.argv[2]];
    if (!mode) throw new Error('Use --status or --stop-idle');
    const socket = await open(mode);
    let data = '';
    for await (const chunk of socket) data += chunk;
    if (mode === 1) {
      const status = JSON.parse(data);
      console.log(JSON.stringify({ ...status, availableBytes: os.freemem(), egoMemory: egoMemory() }));
    } else console.log(data);
    if (mode === 2 && !JSON.parse(data).draining) process.exitCode = 2;
  })().catch(error => { console.error(error.message); process.exit(1); });
}
