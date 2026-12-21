'use strict';

const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { readYoncodeHandoff } = require('./yoncode-handoff-status');

const CLEANUP_GRACE_MS = 30_000;
const POLL_MS = 1000;

function startCleanupWorker(directory, runId) {
  const child = spawn(process.execPath, [__filename, directory, runId], {
    // A non-detached child belongs to the Windows host job and dies with stdio.
    detached: true, stdio: 'ignore', windowsHide: true, cwd: __dirname
  });
  child.on('error', error => process.stderr.write(`Unable to start Ego space cleanup: ${error.message}\n`));
  child.unref();
  return child.pid;
}

function hostAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

async function cleanupAfterHost(service, runId) {
  let checkAgainAt = 0;
  while (true) {
    const run = service.run(runId);
    let { cleanup } = run;
    if (cleanup.state !== 'deferred') return;
    if (cleanup.dueAt == null && service.now() >= checkAgainAt) {
      const handoff = await readYoncodeHandoff(run, cleanup.attemptId);
      cleanup = service.updateCleanupDeadline(runId, handoff);
      checkAgainAt = service.now() + 5000;
    }
    if (cleanup.state !== 'deferred') return;
    const remaining = cleanup.dueAt == null ? POLL_MS : cleanup.dueAt - service.now();
    if (remaining > 0 && cleanup.dueAt != null && service.canShortenGrace(run)) {
      await service.flushDeferredCleanup(runId);
      // The transaction rechecks both memory and ownership. A transient
      // pressure spike must not lose the original deadline.
      if (service.run(runId).cleanup.state !== 'deferred') return;
    }
    if (remaining <= 0) {
      await service.flushDeferredCleanup(runId);
      return;
    }
    await delay(Math.min(POLL_MS, remaining));
  }
}

module.exports = { CLEANUP_GRACE_MS, startCleanupWorker, hostAlive, cleanupAfterHost };

if (require.main === module) {
  const [, , dataDir, runId] = process.argv;
  const { createService } = require('./service');
  const service = createService({ dataDir });
  cleanupAfterHost(service, runId).finally(() => service.close()).catch(error => {
    process.stderr.write(`Ego space cleanup failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
