'use strict';

const { acceptanceProgress, valueAt, fresh, matchesValue, readbackUsable } = require('./acceptance-progress');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { isDeepStrictEqual } = require('node:util');
const { CLEANUP_GRACE_MS, startCleanupWorker, hostAlive } = require('./yoncode-space-cleanup');
const { bindImprovement } = require('./review/improvements');
const { Store } = require('./storage');
const { Memory, matchesScope } = require('./memory');
const { EgoAdapter, normalizeProfileId, saveRoundResult } = require('./ego');
const { supportsYonbuilder } = require('./yonbuilder-specialties');
const { isAdvancedEdition } = require('./product-edition');
const { apiOnly } = require('./advanced-catalog');
const { routeIntent } = require('./business-routing');
const { ScriptCache, nodeFromUrl, SAME_ORIGIN_PAGE_PREPARATION } = require('./script-cache');
const { MEMO_SHORT } = require('./memo');
const { assertProgram } = require('./program-contract');
const { resolveCodeFile } = require('./browser-source');
const { lookupView, queryReceipt } = require('./mdf-lookup');
const { callReviewToolkit, resolveDomainTag, resolveDomainTags } = require('./review/review-toolkit');

const problem = (code, message, details = {}) => Object.assign(new Error(message), { code, ...details });
const EGO_PAGE_LABEL = /^[A-Za-z][A-Za-z0-9_-]*$/;
const PAGE_LIMIT = 2;
const LOW_MEMORY_BYTES = 3 * 1024 ** 3;
const RECLAIM_BYTES = 6 * 1024 ** 3;
const SHORT_GRACE_MS = 5000;
const isEgoPageLabel = value => typeof value === 'string' && EGO_PAGE_LABEL.test(value);
const edition = domain_tag => domain_tag ? { domain_tag } : {};
function aspProject(sourceUrl, requestId) {
  // The global portal also hosts unrelated projects. Its origin alone does not identify ASP.
  const host = URL.parse(sourceUrl)?.hostname;
  return host === 'aspuat.yonyoucloud.com' ||
    (host === 'global.yonyoucloud.com' && Boolean(requestId?.startsWith('asp-')));
}
const json = value => JSON.parse(JSON.stringify(value));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const fingerprint = value => crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const finishBody = args => ({ outcome: args.outcome, decision: args.decision, note: args.note,
  ...(args.partialHandoff ? { partialHandoff: args.partialHandoff } : {}),
  verification: args.verification || [], usedMemoryIds: args.usedMemoryIds || [],
  updates: args.updates || [], keepPages: args.keepPages || [] });
function archiveHandoff(run) {
  if (run.feedback) run.feedbackHistory = [...(run.feedbackHistory || []),
    { ...run.feedback, ...(run.reviewId ? { reviewId: run.reviewId } : {}) }];
  delete run.feedback;
  delete run.reviewId;
}
function required(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw problem('INVALID_ARGUMENT', `${field} is required`);
  return value;
}
// A live tool response and run_get must show the same field evidence.
function executionResult(execution) {
  const view = small(execution.result);
  if (!view?.truncated || execution.businessTool !== 'flagship_api_read' || !execution.result?.formula?.results) return view;
  return small(require('./flagship-plan').readProjection(execution));
}

function small(value, limit = 14000) {
  const text = JSON.stringify(value);
  return text && text.length > limit ? { truncated: true, preview: text.slice(0, limit) } : value;
}
// The MCP transport writes one newline-delimited JSON-RPC line containing the
// same data twice (content text and structuredContent). Measure that complete
// line with the actual JSON-RPC id: a fixed placeholder id would let a long id
// push a nominally bounded acknowledgement over the wire limit.
const FINISH_RESPONSE_BUDGET = 8192;
function finishWireBytes(data, envelopeId) {
  const structuredContent = { data };
  const result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
  // A direct service.finish call has no JSON-RPC envelope; null is the smallest
  // measured id and leaves that caller conservatively guarded.
  const id = envelopeId === undefined ? null : envelopeId;
  return Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n', 'utf8');
}
function boundedText(value, runId, previewChars = 160) {
  const text = String(value ?? '');
  const bytes = Buffer.byteLength(text, 'utf8');
  return { bytes, truncated: true, preview: text.slice(0, previewChars),
    details: { tool: 'run_get', arguments: { runId } } };
}
function boundedValue(value, limit = 240) {
  const text = JSON.stringify(value);
  return text && text.length > limit ? { truncated: true, preview: text.slice(0, limit) } : value;
}
// Keeps every externally meaningful identifier and status while removing
// arbitrary operator text from the acknowledgement. run_get retains the
// complete feedback, including the original note and handoff prose.
function distinctVerification(verification) {
  const seen = new Set();
  return (verification || []).filter(ref => {
    const key = `${ref.criterionId}\u0000${ref.observationId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function boundedFeedback(feedback, runId, { minimal = false, verification = 'full' } = {}) {
  const { note, partialHandoff, usedMemoryIds, recalledMemoryIds, changedMemoryIds,
    resolvedUnknownExecutions, verification: refs, ...scalars } = feedback;
  const bounded = { ...scalars };
  if (note !== undefined) bounded.note = boundedText(note, runId);
  if (partialHandoff) {
    const { remaining, observedSteps = [], ...handoff } = partialHandoff;
    bounded.partialHandoff = { ...handoff,
      ...(remaining === undefined ? {} : { remaining: boundedText(remaining, runId) }),
      observedSteps: observedSteps.slice(0, 50).map(step => ({
        ...step, step: step.step.length > 160 ? step.step.slice(0, 160) : step.step
      })) };
  }
  const bindings = refs || [];
  if (verification === 'full') bounded.verification = bindings;
  else if (verification === 'distinct') {
    bounded.verification = distinctVerification(bindings);
    if (bounded.verification.length !== bindings.length) bounded.verificationCount = bindings.length;
  } else bounded.verification = { count: bindings.length, bindings: distinctVerification(bindings),
    details: { tool: 'run_get', arguments: { runId } } };
  for (const [key, ids] of Object.entries({ usedMemoryIds, recalledMemoryIds, changedMemoryIds, resolvedUnknownExecutions })) {
    if (ids === undefined) continue;
    // Empty and short identifier lists are smaller inline than summarized.
    bounded[key] = !minimal || ids.length <= 8 ? ids : { count: ids.length, details: { tool: 'run_get', arguments: { runId } } };
  }
  return bounded;
}
function boundedReadback(readback, minimal = false) {
  const { expected, actual, ...rest } = readback;
  if (minimal) return rest;
  return { ...rest, ...(expected === undefined ? {} : { expected: boundedValue(expected) }),
    ...(actual === undefined ? {} : { actual: boundedValue(actual) }) };
}
function executionReference({ executionId, state, executionStopped, startedAt, finishedAt }) {
  return { executionId, state, executionStopped, startedAt, finishedAt };
}
const inProgress = execution => ['queued', 'running'].includes(execution.state);
const nativeRound = execution => execution.nativeRead || execution.nativeWrite;

// Recovery is an instruction for the next observation, never an automatic replay.
function recoveryFor(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  if (!error) return null;
  if (error.code === 'EGO_PAGE_LIMIT') return { kind: 'reuse-page',
    next: 'Inspect task.tabs() and reuse your existing page. Do not close user tabs or replay earlier actions.' };
  if (/unknown ref|stale ref/i.test(text)) return { kind: 'refresh-snapshot',
    next: 'Take a fresh page.snapshot() on the observed Page; choose refs from that snapshot before acting.' };
  if (/page.*label.*not found|no page.*label|page.*not found/i.test(text)) return { kind: 'inspect-pages',
    next: 'Read await task.pages() and await task.tabs(); use an observed label or adopt the intended unmanaged tab.' };
  if (/task space.*not found|TASK_SPACE_(NOT_FOUND|UNAVAILABLE|INACTIVE)|target.*closed|inspected target/i.test(text)) return { kind: 'inspect-space',
    next: 'Inspect current Space and Page ownership and saved execution outcome before explicitly reconnecting. Do not replay a business write.' };
  if (/timeout|timed.out|unresponsive/i.test(text)) return { kind: 'observe-current-state',
    next: 'Query run_get first. Once executionStopped is confirmed, observe the current URL and business state before deciding whether another action is needed.' };
  return null;
}

class BrowserService {
  constructor(options = {}) {
    const host = options.sharedHost;
    this.sharedSession = !!host;
    this.clientContext = options.clientContext;
    this.residentId = host?.ownerId;
    this.activeCalls = 0;
    this.store = host?.store || options.store || new Store(options.dataDir || process.env.BROWSER_AI_DATA_DIR || path.join(os.homedir(), '.browser-ai'));
    this.memory = new Memory(this.store);
    this.ego = host?.ego || options.egoAdapter || new EgoAdapter();
    this.clock = options.clock || Date.now;
    this.id = options.idFactory || crypto.randomUUID;
    this.waitMs = options.waitMs ?? 100;
    this.scriptCache = options.scriptCache || host?.scriptCache || new ScriptCache();
    this.scriptBriefings = new Map();
    this.ownerId = crypto.randomUUID();
    this.pageRuns = new Map(); // Per MCP connection, never the shared resident process.
    this.pending = host?.pending || new Map();
    // Sessions share a browser, not a page budget. Only cold starts compete
    // under pressure; existing spaces, API calls and cleanup can still proceed.
    this.spaceStarts = host?.spaceStarts || new Set();
    this.pageStats = host?.pageStats || { checks: 0, collections: 0, unavailable: 0, measuredPairs: 0, heapDeltaBytes: 0 };
    this.lowMemory = host?.lowMemory || options.lowMemory || (() => os.freemem() < LOW_MEMORY_BYTES);
    this.reclaimPressure = host?.reclaimPressure || options.reclaimPressure || (() => os.freemem() < RECLAIM_BYTES);
    this.closed = false;
    this.yoncodeCleanup = options.yoncodeCleanup === true;
    this.startCleanupWorker = host?.startCleanupWorker || options.startCleanupWorker || startCleanupWorker;
    this.deferredSpaces = new Set();
    this.yoncodeRuns = new Set();
    if (host) return; // Boot/recovery belong to the host, ownership and briefings to this connection.
    this.classifyLegacyRuns();
    if (this.yoncodeCleanup) {
      for (const { id } of this.store.deferredSpaceCleanups()) this.ensureSpaceCleanupWorker(id);
    }
  }

  classifyLegacyRuns() {
    const candidates = this.store.legacyDomainContexts().flatMap(row => {
      const context = { goal: row.goal, url: row.url, previous_tag: row.domainTag, asp_project: aspProject(row.url, row.requestId), review_id: row.reviewId };
      const tools = JSON.parse(row.namedTools);
      if (row.requestId?.startsWith('asp-template:') && row.jsonGoal) {
        const selection = JSON.parse(row.jsonGoal);
        if (selection?.field && (selection.templateId || selection.templateName)) {
          tools.push({ business_tool: 'asp_ui_template_update_field', document_name: selection.documentName,
            document_path: Array.isArray(selection.documentPath) ? selection.documentPath : undefined });
        }
      }
      return [{ runId: row.runId, input: context },
        ...tools.map(tool => ({ runId: row.runId, input: { ...context, ...tool } }))];
    });
    const domainTags = resolveDomainTags(candidates.map(candidate => candidate.input));
    const classified = new Map();
    domainTags.forEach((tag, index) => {
      if (tag) classified.set(candidates[index].runId, tag);
    });
    for (const { runId, input } of candidates) {
      if (classified.get(runId) === input.previous_tag) classified.delete(runId);
    }
    if (!domainTags.length || !classified.size) return;
    this.store.transaction(() => {
      for (const [runId, domainTag] of classified) {
        const run = this.run(runId);
        if (run.domain_tag === domainTag) continue;
        run.domain_tag = domainTag;
        if (run.reviewMemory) run.reviewMemory = { ...run.reviewMemory, domain_tag: domainTag };
        this.store.put('run', runId, run);
        this.store.reclassifyDependents(runId, domainTag, run.url);
      }
    });
  }

  now() { return this.clock(); }
  run(id) {
    const run = this.store.get('run', required(id, 'runId'));
    if (!run) throw problem('RUN_NOT_FOUND', 'Unknown runId');
    return run;
  }
  reviewState(run) {
    if (!run.feedback) return 'not_ready';
    const current = run.feedback.sequence === undefined ? this.store.legacyHandoffIsCurrent(run) : run.feedback.sequence === run.sequence;
    if (!current) return 'not_ready';
    return run.reviewId ? 'reviewed' : 'pending';
  }
  async canSnapshotExecution(execution) {
    if (this.pending.has(execution.executionId)) return false;
    if (execution.state === 'queued' || nativeRound(execution)) {
      if (execution.providerPid && hostAlive(execution.providerPid)) return false;
      if (!Number.isSafeInteger(execution.ownerPid) || execution.ownerPid < 1) return false;
      try { process.kill(execution.ownerPid, 0); }
      catch (error) { return error.code === 'ESRCH'; }
      return false;
    }
    // The adapter inspects the original invocation artifacts. No refresh, dispatch or cleanup.
    const recovered = await this.ego.recover?.(execution);
    return recovered?.executionStopped === true && recovered.state !== 'running';
  }

  async pendingReviews(cursor, limit, domainTag) {
    const idleBefore = this.now() - 30 * 60 * 1000;
    for (const candidate of this.store.handoffCandidates(idleBefore, domainTag)) {
      if (this.reviewState(candidate) !== 'not_ready') continue;
      const unsettled = this.store.unsettledExecutions(candidate.runId);
      const stopped = await Promise.all(unsettled.map(execution => this.canSnapshotExecution(execution)));
      if (stopped.includes(false)) continue;
      this.store.transaction(() => {
        const run = this.run(candidate.runId);
        if (run.sequence !== candidate.sequence || run.updatedAt !== candidate.updatedAt || run.state !== candidate.state ||
          run.domain_tag !== candidate.domain_tag || this.reviewState(run) !== 'not_ready' ||
          !isDeepStrictEqual(unsettled, this.store.unsettledExecutions(run.runId))) return;
        archiveHandoff(run);
        const note = run.state === 'awaiting_user' ? 'Execution paused for user action before run_finish.' :
          'No run_finish after 30 minutes without execution activity.';
        run.feedback = { requestId: `auto-handoff:${this.id()}`, sequence: run.sequence, source: 'eval_pending',
          outcome: 'unknown', verification: [], usedMemoryIds: [], changedMemoryIds: [], note, submittedAt: this.now() };
        this.store.put('run', run.runId, run);
        this.record(run, null, 'incident', { type: 'run-feedback', ...run.feedback });
      });
    }
    return this.store.pendingReviews(cursor, limit, domainTag);
  }

  criterionReadbacks(run, verification = run.feedback?.verification ?? []) {
    return run.criteria.map(criterion => {
      const step = run.steps?.find(item => item.ids.includes(criterion.id));
      const target = { criterionId: criterion.id, path: criterion.path,
        expected: criterion.check === 'nonEmptyArray' ? { check: criterion.check } : small(criterion.equals) };
      const ref = verification.find(v => v.criterionId === criterion.id);
      const observation = ref && this.store.get('observation', ref.observationId);
      if (!observation || observation.runId !== run.runId || !readbackUsable(observation.value)) return { ...target, found: false };
      const { found, value } = valueAt(observation.value, criterion.path);
      return { ...target, observationId: observation.observationId, executionId: observation.executionId,
        observedAt: observation.observedAt, found, afterLastWrite: fresh(observation.sequence, step, run.lastWriteSequence),
        ...(found ? { actual: small(value), matchesExpected: matchesValue(criterion, value) } : {}) };
    });
  }
  request(tool, runId, args) {
    required(args.requestId, 'requestId');
    const key = `${tool}:${runId || ''}:${args.requestId}`;
    const hash = fingerprint(args);
    const previous = this.store.get('request', key);
    if (previous && previous.hash !== hash) throw problem('REQUEST_CONFLICT',
      'requestId already has a different payload. Read the saved run with run_get; use a new requestId only for an intentional new action.',
      { existingRequest: { tool, runId: previous.runId || runId, executionId: previous.executionId } });
    return { key, hash, previous };
  }
  saveRequest(request, result) {
    this.store.put('request', request.key, { id: request.key, hash: request.hash, ...result });
  }
  record({ runId, domain_tag }, executionId, kind, payload, captureSource) {
    return this.store.append({ recordId: this.id(), runId, executionId: executionId || null,
      kind, producerId: 'browser-ai-mcp', streamId: runId, source: 'mcp',
      ...(this.sharedSession && (kind === 'execution' || payload.type === 'run-begin')
        ? { residentId: this.residentId, clientId: this.ownerId } : {}),
      observedAt: this.now(), receivedAt: this.now(), ...edition(domain_tag), ...(captureSource ? { captureSource } : {}), payload });
  }

  recall(url, goal, domainTag) {
    return this.memory.search({ url, goal: goal.slice(0, 500), ...edition(domainTag) });
  }

  scriptContext(run, args = {}) {
    const previous = run.scriptContext || { url: run.url, node: nodeFromUrl(run.url), productVersion: '', pageLabel: run.pageLabel };
    const declared = args.context || {};
    const url = declared.url ?? previous.url;
    const pageLabel = declared.pageLabel || previous.pageLabel || run.pageLabel;
    const changedPage = url !== previous.url || pageLabel !== previous.pageLabel;
    const intent = declared.intent ?? (changedPage ? undefined : previous.intent);
    return { url, pageLabel, ...(intent ? { intent } : {}),
      node: declared.node ?? (changedPage ? nodeFromUrl(url) : previous.node),
      productVersion: declared.productVersion ?? previous.productVersion };
  }

  prepareScripts(run, args = {}, { resume = false } = {}) {
    const context = this.scriptContext(run, args);
    const started = performance.now();
    const matches = run.apiOnly ? [] : this.scriptCache.match({ goal: context.intent || run.goal, edition: run.domain_tag, ...context });
    const matchMs = Math.round(performance.now() - started);
    const scope = fingerprint({ ownerId: this.ownerId, goal: run.goal, edition: run.domain_tag, context,
      packages: matches.map(({ id, version, digest }) => ({ id, version, digest })) });
    const previous = this.scriptBriefings.get(run.runId);
    const acknowledgment = args.script?.briefingId || args.scriptBriefingId;
    const forceResume = resume && args.resumeAfterUserAction &&
      !(previous?.resumePending && acknowledgment === previous.briefingId);
    if (!isDeepStrictEqual(run.scriptContext, context)) {
      run.scriptContext = context;
      this.store.put('run', run.runId, run);
    }
    if (previous?.scope === scope && !forceResume) return previous.view;
    const briefingId = matches.length ? this.id() : null;
    const view = { status: matches.length ? 'matched' : 'miss', context,
      ...(!matches.length && supportsYonbuilder(run.domain_tag) ? routeIntent(context.intent || run.goal, this.yoncodeCleanup) : {}),
      ...(!matches.length ? { availableProcedures: run.apiOnly ? [] : this.scriptCache.forEdition(run.domain_tag).map(({ id, name }) => ({ id, name })) } : {}),
      ...(!matches.length && supportsYonbuilder(run.domain_tag) ? {
        productDiscovery: { tool: 'product_tools', arguments: { runId: run.runId } }
      } : {}),
      matches: matches.map(match => ({ ...match,
        currentNode: context.node || '待本次页面核对',
        currentProductVersion: context.productVersion || '未提供具体发行号',
        briefingId,
        invoke: { tool: 'browser_run', purpose: match.purpose === 'observe' ? 'observe' : 'execute',
          script: { id: match.id, version: match.version, briefingId } } })),
      policy: run.apiOnly ? '本次只用 OpenAPI，不打开网页。' :
        '先读匹配脚本说明，再决定动作和参考普通经验；memo:false 不跳过说明。未命中可使用普通 code。' };
    this.scriptBriefings.set(run.runId, { scope, briefingId, view, resumePending: !!forceResume });
    this.record(run, null, 'incident', { type: 'script-cache', phase: 'match', context, matchMs,
      reason: forceResume ? 'resume_after_user_action' : previous ? 'context_or_package_changed' : 'new_or_restored_session',
      matches: matches.map(({ id, version, digest }) => ({ id, version, digest })) });
    if (matches.length) this.record(run, null, 'incident', { type: 'script-cache', phase: 'inject',
      briefingId, context, briefings: view.matches });
    return view;
  }

  scriptResponse(run, data, scriptCache = this.prepareScripts(run)) {
    const { scriptCache: usedScript, ...body } = data;
    return { scriptCache,
      guidance: [...scriptCache.matches.map(match => ({ kind: 'script', ...match })),
        { kind: 'memory', ...run.recalledMemory }],
      ...body, ...(usedScript?.id ? { usedScript } : {}) };
  }

  appendStep(run, intent, criteria, verification = [], source = 'declared') {
    if (!criteria.length || criteria.some(c => !c.id || !c.path ||
      (Object.hasOwn(c, 'equals') === (c.check === 'nonEmptyArray')))) {
      throw problem('INVALID_ARGUMENT', 'Each step criterion needs an id, path and either equals or check: nonEmptyArray');
    }
    const ids = [...run.criteria, ...criteria].map(c => c.id);
    if (new Set(ids).size !== ids.length || ids.length > 30) {
      throw problem('INVALID_ARGUMENT', 'Use unique criterion IDs, up to 30 per run');
    }
    if (!run.steps) run.steps = [{ intent: run.goal, after: 0, ids: run.criteria.map(c => c.id) }];
    const previous = run.steps.at(-1);
    const checked = this.criterionReadbacks(run, verification);
    for (const ref of verification) {
      const result = checked.find(c => c.criterionId === ref.criterionId);
      if (!previous.ids.includes(ref.criterionId) || !result?.afterLastWrite || !result.matchesExpected) {
        throw problem('VERIFICATION_FAILED', 'Previous step reference does not verify its criterion');
      }
    }
    previous.through = run.sequence;
    previous.lastWrite = run.lastWriteSequence || 0;
    previous.verification = verification;
    run.steps.push({ intent, source, after: run.sequence, ids: criteria.map(c => c.id) });
    delete run.returnedQuery;
    run.criteria.push(...criteria);
    run.updatedAt = this.now();
    this.store.put('run', run.runId, run);
    this.record(run, null, 'incident', { type: 'step-begin', intent, after: run.sequence, criteria });
  }

  step(args) {
    return this.store.transaction(() => {
      const request = this.request('run_step', args.runId, args);
      const run = this.run(args.runId);
      if (!request.previous) {
        if (run.state !== 'active' || run.feedback) throw problem('RUN_CLOSED', 'An active run is required');
        this.appendStep(run, args.intent, args.criteria, args.verification);
        this.saveRequest(request, { runId: run.runId });
      }
      const current = run.steps.at(-1);
      return { runId: run.runId, steps: run.steps, criteria: run.criteria,
        scriptCache: this.prepareScripts(run, { context: { intent: current.intent } }) };
    });
  }

  findScript({ runId, intent, context }) {
    return this.store.transaction(() => {
      const run = this.run(runId);
      if (run.feedback || run.state !== 'active') throw problem('RUN_CLOSED', 'An active run is required');
      const briefing = this.prepareScripts(run, { context: { ...context, intent } });
      // A unique procedure may supply the new step's observable postcondition.
      const match = briefing.matches.length === 1 ? briefing.matches[0] : null;
      if (run.sequence && match?.requiredArray) {
        const current = run.steps?.at(-1);
        if (current?.source === 'declared' && (!current.lookupIntent || current.lookupIntent === intent || current.intent === intent)) {
          const covered = run.criteria.some(c => current.ids.includes(c.id) &&
            c.path === match.requiredArray && (c.check === 'nonEmptyArray' || (Array.isArray(c.equals) && c.equals.length)));
          if (!covered) {
            const id = 'step-' + run.steps.length + '-' + match.id;
            if (run.criteria.length >= 30 || run.criteria.some(c => c.id === id)) {
              throw problem('INVALID_ARGUMENT', 'Cannot add the required array criterion');
            }
            run.criteria.push({ id, path: match.requiredArray, check: 'nonEmptyArray' });
            current.ids.push(id);
          }
          current.lookupIntent = intent;
          this.store.put('run', runId, run);
        } else if (current?.intent !== intent) {
          const id = 'step-' + ((run.steps?.length || 1) + 1) + '-' + match.id;
          this.appendStep(run, intent, [{ id, path: match.requiredArray, check: 'nonEmptyArray' }], [], 'procedure');
        }
      }
      return { ...briefing, steps: run.steps, criteria: run.criteria };
    });
  }

  scriptGate(args, briefing) {
    const selected = args.script && briefing.matches.find(match => match.id === args.script.id);
    if (args.script && !selected) return briefing.matches.length ? 'package_not_matched' : 'no_matching_package';
    if (selected && selected.version !== args.script.version) return 'version_changed';
    if (briefing.matches.length && (args.script?.briefingId || args.scriptBriefingId) !== briefing.matches[0].briefingId) return 'briefing_not_current';
    return null;
  }

  scriptRequired(run, args, briefing, reason) {
    this.record(run, null, 'incident', { type: 'script-cache', phase: 'fallback', reason,
      requestedScript: args.script || null, context: briefing.context });
    return this.scriptResponse(run, {
      state: reason === 'no_matching_package' ? 'script_cache_unavailable' : 'script_briefing_required',
      executionStarted: false, reason,
      next: reason === 'no_matching_package'
        ? 'The selected package does not match. Observe the current page and use ordinary code exploration.'
        : 'Read the current script briefing before choosing an action. Retry the same requestId with invoke.script, or use code with scriptBriefingId and a fallbackReason.'
    }, briefing);
  }

  begin(args, domainContext, route) {
    const response = this.store.transaction(() => {
      const request = this.request('run_begin', null, args);
      if (request.previous) {
        const run = this.run(request.previous.runId);
        return this.scriptResponse(run, { ...run, recalledMemory: this.recalledForEdition(run), memo: MEMO_SHORT });
      }
      required(args.goal, 'goal');
      const url = new URL(required(args.url, 'url'));
      if (!['http:', 'https:'].includes(url.protocol)) throw problem('INVALID_ARGUMENT', 'url must use HTTP(S)');
      const criteria = args.criteria || [];
      if (!Array.isArray(criteria) || criteria.some(c => !c || typeof c.id !== 'string' || typeof c.path !== 'string' || !Object.hasOwn(c, 'equals')) ||
        new Set(criteria.map(c => c.id)).size !== criteria.length) throw problem('INVALID_ARGUMENT', 'criteria require unique id, path and equals');
      let reviewMemory = args.reviewMemory === undefined ? undefined : callReviewToolkit('normalize-memory', args.reviewMemory).memory;
      const context = { goal: args.goal, url: url.href, asp_project: aspProject(url.href, args.requestId), ...domainContext };
      const domainTag = resolveDomainTag({ ...context, domain_tag: args.domain_tag ?? reviewMemory?.domain_tag });
      if (reviewMemory) {
        if (reviewMemory.domain_tag && reviewMemory.domain_tag !== domainTag &&
            resolveDomainTag({ ...context, domain_tag: reviewMemory.domain_tag }) !== domainTag) {
          throw problem('DOMAIN_TAG_MISMATCH', 'The review memory and run must use the same product edition');
        }
        reviewMemory = { ...reviewMemory, ...edition(domainTag) };
      }
      const recalledMemory = this.recall(url.href, args.goal, domainTag);
      for (const memoryId of args.recipeIds || []) {
        if (this.memory.get(memoryId).domain_tag !== domainTag) {
          throw problem('INVALID_MEMORY', 'Memory must match the task product edition');
        }
      }
      const runId = this.id();
      const profileId = normalizeProfileId(route?.profileId ?? args.profileId);
      const run = { runId, goal: args.goal, url: url.href, criteria: json(criteria),
        state: 'active', createdAt: this.now(), updatedAt: this.now(), sequence: 0,
        spaceId: null, pageLabel: 'p1', name: `browser-ai:${runId}`,
        ...(profileId ? { profileId } : {}),
        ...(route ? { accountProfileId: route.accountProfileId, browserRole: route.browserRole,
          roleCheckedAt: route.roleCheckedAt, discoveryRunId: route.discoveryRunId } : {}),
        ...edition(domainTag),
        ...(isAdvancedEdition(domainTag) && apiOnly(args.goal) ? { apiOnly: true } : {}),
        ...(reviewMemory ? { reviewMemory } : {}),
        ...bindImprovement(this, args, domainTag),
        ...(args.sessionSource ? { sessionSource: args.sessionSource } : {}),
        recalledMemory, cleanup: { state: 'not_requested' } };
      if (args.continueFromRunId) this.continueSpace(run, args.continueFromRunId);
      if (this.yoncodeCleanup) this.yoncodeRuns.add(runId);
      this.store.put('run', runId, run);
      this.saveRequest(request, { runId });
      this.record(run, null, 'incident', { type: 'run-begin', goal: run.goal });
      return this.scriptResponse(run, { ...run, memo: MEMO_SHORT }, this.prepareScripts(run, args));
    });
    if (response.continuedFromRunId && response.spaceOwnerId === this.ownerId && response.cleanup.state === 'not_requested') {
      this.pageRuns.set(response.name, response.runId);
    }
    return response;
  }

  continueSpace(run, previousRunId) {
    if (!this.yoncodeCleanup) throw problem('INVALID_ARGUMENT', 'Space continuation requires the YonCode MCP mode');
    const previous = this.run(previousRunId);
    if (new URL(previous.url).origin !== new URL(run.url).origin || previous.domain_tag !== run.domain_tag ||
        (run.profileId && previous.profileId && run.profileId !== previous.profileId)) {
      throw problem('SPACE_SCOPE_MISMATCH', 'Continue in the same application origin, product edition and Ego profile');
    }
    const cleanup = previous.cleanup;
    if (previous.spaceId == null || cleanup.state !== 'deferred' ||
        (cleanup.dueAt != null && cleanup.dueAt <= this.now())) {
      throw problem('SPACE_UNAVAILABLE', 'The previous Ego space is no longer eligible for continuation');
    }
    run.name = previous.name;
    run.agentPages = previous.agentPages ?? 1;
    this.pageAllowance(run);
    Object.assign(run, { spaceId: previous.spaceId, pageLabel: previous.pageLabel, spaceOwnerId: this.ownerId,
      ...(previous.profileId ? { profileId: previous.profileId } : {}),
      continuedFromRunId: previous.runId });
    Object.assign(cleanup, { state: 'continued', continuedByRunId: run.runId, finishedAt: this.now() });
    this.store.put('run', previous.runId, previous);
    this.record(previous, cleanup.executionId, 'incident', { type: 'space-continuation', runId: run.runId });
  }

  executions(runId) { return this.store.executionsForRun(runId); }
  // A disconnected host may leave a completed wrapper behind. Reconcile only
  // its current round; refreshing whole runs here would also dispatch cleanup.
  async recoverOrphans() {
    for (const { id, hostPid } of this.store.returnedQueries()) {
      if (!hostAlive(hostPid)) this.deferUnhandedSpace(id, hostPid);
    }
    for (const execution of this.store.unfinishedRounds()) {
      if (!execution.ownerPid || hostAlive(execution.ownerPid)) continue;
      const run = this.run(execution.runId);
      if (run.sequence !== execution.sequence || run.feedback) continue;
      if (execution.state === 'queued' || nativeRound(execution)) {
        this.failUnclaimed(execution);
        continue;
      }
      const result = await this.ego.recover(execution);
      if (result?.executionStopped) this.complete(execution.executionId, result);
    }
  }

  failUnclaimed(execution) {
    if (execution.nativeWrite && execution.state !== 'queued') {
      // A provider can outlive the client. Never redispatch it or convert an
      // interrupted write into a definite rejection.
      if (execution.executionStopped || execution.providerPid && hostAlive(execution.providerPid)) return;
      let saved;
      try { saved = JSON.parse(fs.readFileSync(path.join(execution.directory, 'result.json'), 'utf8')); }
      catch { /* No complete receipt. Reconcile using a fresh business read. */ }
      if (saved?.runId === execution.runId && saved.executionId === execution.executionId && saved.executionStopped) {
        return this.complete(execution.executionId, saved);
      }
      return this.complete(execution.executionId, { state: 'outcome_unknown', executionStopped: true,
        error: { code: 'WRITE_INTERRUPTED', message: 'Read back the original record before continuing. Do not repeat the write.' } });
    }
    if (execution.nativeRead && execution.state !== 'queued') {
      return this.complete(execution.executionId, { state: 'failed', executionStopped: true,
        error: { code: 'READ_INTERRUPTED', message: 'The read owner exited without a result. Start a fresh query.' } });
    }
    this.complete(execution.executionId, { state: 'failed', executionStopped: true,
      error: { code: 'DISPATCH_NOT_STARTED', message: 'The owner exited before claiming this queued execution', executionStarted: false } });
  }

  async refresh(runId) {
    const executions = this.executions(runId);
    for (const execution of executions) {
      if (!['queued', 'running', 'outcome_unknown'].includes(execution.state) || this.pending.has(execution.executionId)) continue;
      if (execution.state === 'queued' || nativeRound(execution)) {
        if (!execution.ownerPid || !hostAlive(execution.ownerPid)) this.failUnclaimed(execution);
        continue;
      }
      if (!this.ego.recover) continue;
      const result = await this.ego.recover(execution);
      if (result && result.state !== 'running') this.complete(execution.executionId, result);
      else if (result?.spaceId) this.store.transaction(() => {
        const run = this.run(runId); run.spaceId = result.spaceId; this.store.put('run', runId, run);
      });
    }
    let run = this.run(runId);
    if (run.cleanup.state === 'pending') this.launchCleanup(run);
    else if (['running', 'outcome_unknown'].includes(run.cleanup.state) && !this.pending.has(run.cleanup.executionId) && this.ego.recover) {
      const result = await this.ego.recover(run.cleanup);
      if (result && result.state !== 'running') this.completeCleanup(runId, result);
    }
    return this.run(runId);
  }

  pageAllowance(run) {
    let free = PAGE_LIMIT;
    for (const [name, id] of this.pageRuns) {
      if (name === run.name) continue; // Also covers an explicit continuation.
      const peer = this.run(id);
      if (peer.spaceOwnerId !== this.ownerId || peer.state === 'awaiting_user' ||
          ['succeeded', 'skipped', 'continued', 'not_needed'].includes(peer.cleanup.state)) {
        this.pageRuns.delete(name);
        continue;
      }
      free -= peer.reservedPages ?? peer.agentPages ?? 0;
    }
    if (free < (run.agentPages ?? 1) && (run.spaceId == null || run.spaceOwnerId !== this.ownerId)) {
      throw problem('EGO_PAGE_LIMIT', 'Other runs still own protected or busy pages. Reuse their existing tabs or return an idle run with keepPages: []. Do not replay a write.', { executionStarted: false });
    }
    return Math.max(0, free);
  }

  async browserRun(args, { lastWriteSequence, waitMs = this.waitMs, read, write, body } = {}) {
    // Only trusted host operations can supply a callback. They share the
    // run's sequencing and readback rules without acquiring an Ego page.
    const native = read || write;
    if (native && (typeof native !== 'function' || read && write || !args.businessTool ||
        args.purpose !== (write ? 'execute' : 'observe') ||
        args.script || args.code !== undefined || args.codeFile !== undefined)) {
      throw problem('INVALID_ARGUMENT', 'A native operation must match its declared purpose and cannot include browser code');
    }
    if (!native && this.run(args.runId).apiOnly) {
      throw problem('INVALID_ARGUMENT', '此任务限定 OpenAPI，不打开网页。', { executionStarted: false });
    }
    args = resolveCodeFile(args);
    await this.refresh(args.runId);
    const prepare = () => this.store.transaction(() => {
      const run = this.run(args.runId);
      if (lastWriteSequence !== undefined && (run.lastWriteSequence ?? 0) !== lastWriteSequence) {
        throw problem('BATCH_STALE', 'A newer write exists in this run. Use a new batch requestId after the write.');
      }
      // A named workbench read keeps its request identity across implementation revisions.
      const identity = args.businessTool ? { requestId: args.requestId, businessTool: args.businessTool,
        pageLabel: args.pageLabel, args: args.args, ...edition(args.domain_tag) } : args;
      // Compare the submitted body on retries, but keep it out of the
      // persisted execution and its artifacts. Write keys span site runs.
      const request = write
        ? this.request('native_write', new URL(run.url).origin, { ...identity, runId: run.runId, body, resolutions: args.resolutions })
        : this.request('browser_run', args.runId, identity);
      if (request.previous) return this.store.get('execution', request.previous.executionId);
      if (run.feedback && run.feedback.outcome !== 'unknown' ||
          !['active', 'needs_verification', 'awaiting_user'].includes(run.state) ||
          run.cleanup.afterSessionEnd) throw problem('RUN_CLOSED', 'This run is already finishing or closed');
      if (run.state === 'awaiting_user' && !args.resumeAfterUserAction) throw problem('USER_ACTION_REQUIRED', 'Complete the requested browser action, then resumeAfterUserAction after user confirmation');
      const briefing = this.prepareScripts(run, args, { resume: true });
      const reason = args.businessTool ? null : this.scriptGate(args, briefing);
      if (reason) return this.scriptRequired(run, args, briefing, reason);
      if (args.script && args.code !== undefined) throw problem('INVALID_ARGUMENT', 'Provide script or code, not both');
      let code = args.code;
      let usedScript = null;
      let preparePage = null;
      let pageLabel = args.pageLabel || run.pageLabel;
      if (args.script) {
        const selected = briefing.matches.find(match => match.id === args.script.id);
        if (args.purpose !== selected.invoke.purpose) throw problem('INVALID_ARGUMENT', 'Use the purpose advertised in the script briefing');
        try { code = this.scriptCache.code(selected.id, selected.version, selected.digest); }
        catch (error) {
          if (error.code !== 'SCRIPT_VERSION_MISMATCH' && error.code !== 'SCRIPT_NOT_FOUND') throw error;
          this.scriptBriefings.delete(run.runId);
          return this.scriptRequired(run, args, this.prepareScripts(run, args), 'package_changed');
        }
        usedScript = { id: selected.id, version: selected.version, digest: selected.digest,
          briefingId: selected.briefingId, context: briefing.context };
        if (selected.purpose === 'observe' && selected.pagePreparation === SAME_ORIGIN_PAGE_PREPARATION) {
          preparePage = { url: run.url, origin: new URL(run.url).origin };
          if (args.pageLabel && !isEgoPageLabel(args.pageLabel)) {
            if (args.pageLabel === briefing.context.pageLabel) {
              pageLabel = run.pageLabel;
            } else {
              throw problem('INVALID_ARGUMENT',
                'pageLabel must be an Ego managed page label such as p1; pass a business page name in context.pageLabel');
            }
          }
        }
      }
      if (!native && (typeof code !== 'string' || !code.trim())) throw problem('INVALID_ARGUMENT',
        'Provide code (inline JavaScript), codeFile (an absolute UTF-8 file on the MCP host), or script from the current briefing.',
        { executionStarted: false });
      if (!['execute', 'observe'].includes(args.purpose)) throw problem('INVALID_ARGUMENT', 'purpose must be execute or observe');
      if (args.timeoutMs !== undefined && (!Number.isInteger(args.timeoutMs) || args.timeoutMs < 1000 || args.timeoutMs > 120000)) throw problem('INVALID_ARGUMENT', 'timeoutMs must be between 1000 and 120000');
      const previous = this.executions(run.runId);
      const active = previous.filter(inProgress);
      if (active.length) throw problem('RUN_BUSY', 'Wait for the listed execution to stop using run_get with its executionId', {
        runId: run.runId, blockingExecutions: active.map(executionReference)
      });
      if (args.businessTool) {
        const domainTag = resolveDomainTag({ goal: run.goal, url: run.url, asp_project: aspProject(run.url), domain_tag: args.domain_tag, business_tool: args.businessTool,
          node_name: args.args?.nodeName, document_name: args.args?.documentName, document_path: args.args?.documentPath });
        if (domainTag && run.domain_tag !== domainTag) {
          if (run.domain_tag) throw problem('DOMAIN_TAG_MISMATCH', 'The named tool and run must use the same product edition');
          run.domain_tag = domainTag;
          if (run.reviewMemory) run.reviewMemory = { ...run.reviewMemory, domain_tag: domainTag };
          run.recalledMemory = this.recall(run.url, run.goal, domainTag);
        }
      }
      for (const resolution of args.resolutions || []) {
        const execution = previous.find(e => e.executionId === resolution.executionId);
        const observation = this.store.get('observation', resolution.observationId);
        if (!execution || execution.state !== 'outcome_unknown' || !execution.executionStopped ||
          !observation || observation.runId !== run.runId || !readbackUsable(observation.value) || observation.sequence <= execution.sequence) throw problem('INVALID_RESOLUTION', 'Resolve a stopped unknown execution using a later same-run observation');
        required(resolution.note, 'resolution.note');
        const value = { observationId: resolution.observationId, note: resolution.note };
        if (execution.resolution && !isDeepStrictEqual(execution.resolution, value)) throw problem('REQUEST_CONFLICT', 'The unknown execution already has a different resolution');
        execution.resolution = value;
        this.store.put('execution', execution.executionId, execution);
        this.record(run, execution.executionId, 'incident', { type: 'outcome-resolution', ...value });
      }
      const unknown = previous.filter(e => e.state === 'outcome_unknown' && !e.resolution);
      if (unknown.some(e => !e.executionStopped) || unknown.length && args.purpose !== 'observe') {
        throw problem('OUTCOME_UNKNOWN', 'Query run_get for each unresolved execution. Once stopped, record a later same-run observation before another write', {
          runId: run.runId, blockingExecutions: unknown.map(executionReference)
        });
      }
      // Reject definite SDK/context mistakes before dispatch or write sequencing.
      // Request deduplication above still returns an existing invocation unchanged.
      const programCheck = native ? { warnings: [] } : assertProgram(code);
      const pageAllowance = native ? undefined : this.pageAllowance(run);
      const executionId = this.id();
      if (run.feedback) run.feedback.sequence ??= run.sequence;
      const pageRules = args.memo === false ? [] : this.memory.pageRules(new URL(run.url), run.domain_tag);
      if (!native) {
        if (run.spaceOwnerId !== this.ownerId) delete run.pageResources;
        run.spaceOwnerId = this.ownerId;
      }
      delete run.returnedQuery;
      if (!native && this.yoncodeCleanup) this.yoncodeRuns.add(run.runId);
      const requestedProfileId = normalizeProfileId(args.profileId);
      if (requestedProfileId) {
        if (run.spaceId != null && run.profileId !== requestedProfileId) {
          throw problem('PROFILE_IMMUTABLE', `profileId "${requestedProfileId}" cannot change after Ego space ${run.spaceId} is created; start a separate run for another profile.`);
        }
        if (run.spaceId == null && run.profileId && run.profileId !== requestedProfileId) {
          throw problem('PROFILE_MISMATCH', `Run ${run.runId} is pinned to profile "${run.profileId}", not "${requestedProfileId}".`);
        }
        if (run.spaceId == null) run.profileId = requestedProfileId;
      }
      // Reserve before dispatch so parallel rounds cannot both spend the last page.
      if (!native) run.reservedPages = Math.max(pageAllowance, run.agentPages ?? 0);
      const execution = { executionId, runId: run.runId, requestId: args.requestId, state: 'queued', pageAllowance,
        protectPages: unknown.length > 0 || run.state === 'needs_verification' || run.state === 'awaiting_user',
        ...(args.mdfLookup ? { mdfLookup: true } : {}),
        sequence: ++run.sequence, purpose: args.purpose, code, ...(usedScript ? { scriptCache: usedScript } : {}),
        ...(args.codeFile ? { codeSource: { kind: 'file', path: args.codeFile, sha256: args.codeFileSha256 } } : {}),
        ...(preparePage ? { preparePage } : {}), args: args.args ?? null,
        ...(previous.length ? { previousExecutionId: previous.at(-1).executionId } : {}),
        ...edition(run.domain_tag),
        ...(args.businessTool ? { businessTool: args.businessTool } : {}),
        timeoutMs: args.timeoutMs || 30000, spaceId: run.spaceId, profileId: run.profileId ?? null, name: run.name,
        ...(run.continuedFromRunId || (this.sharedSession && run.spaceId != null) ? { verifySpaceIdentity: true } : {}),
        pageLabel, resumeAfterUserAction: args.resumeAfterUserAction === true,
        memo: args.memo !== false,
        pageMemoRead: pageRules.some(rule => rule.match?.dialogTitle) ? 'dialog' : pageRules.length ? 'url' : null,
        programWarnings: programCheck.warnings,
        ...(read ? { nativeRead: true } : {}),
        ...(write ? { nativeWrite: true } : {}),
        directory: path.join(this.store.directory, 'executions', executionId),
        ownerId: this.ownerId, ownerPid: process.pid, startedAt: this.now(), executionStopped: false };
      if (args.purpose === 'execute') run.lastWriteSequence = execution.sequence;
      run.state = 'active'; run.updatedAt = this.now();
      this.store.put('run', run.runId, run);
      this.store.put('execution', executionId, execution);
      this.saveRequest(request, { runId: run.runId, executionId });
      const currentBriefing = this.scriptBriefings.get(run.runId);
      if (currentBriefing) currentBriefing.resumePending = false;
      if (usedScript) this.record(run, executionId, 'incident', { type: 'script-cache', phase: 'use', ...usedScript });
      else if (args.businessTool) this.record(run, executionId, 'incident', { type: 'script-cache', phase: 'product-tool',
        businessTool: args.businessTool, context: briefing.context });
      else this.record(run, executionId, 'incident', { type: 'script-cache', phase: 'fallback',
        reason: briefing.matches.length ? args.fallbackReason || 'caller_selected_code_after_briefing' : 'no_matching_package',
        briefingId: args.scriptBriefingId || null, context: briefing.context });
      this.record(run, executionId, 'execution', { phase: 'intent', sequence: execution.sequence, purpose: execution.purpose });
      return execution;
    });
    let execution;
    try { execution = prepare(); }
    catch (error) {
      // Admission failed before any browser action or durable intent. Only
      // explicitly relinquished spaces can give up their continuation window.
      if (error.code !== 'EGO_PAGE_LIMIT' || error.executionStarted !== false) throw error;
      const idle = [...this.pageRuns.values()].map(id => this.run(id))
        .filter(peer => peer.cleanup.state === 'deferred' && peer.cleanup.releaseIdle)
        .sort((a,b) => a.createdAt - b.createdAt);
      for (const peer of idle) {
        await this.flushDeferredCleanup(peer.runId, { pressure: true });
        // A protected tab can refuse early cleanup. Try the next surrendered
        // space, never an active one or a request already dispatched.
        try { execution = prepare(); break; }
        catch (retry) {
          if (retry.code !== 'EGO_PAGE_LIMIT' || retry.executionStarted !== false) throw retry;
        }
      }
      if (!execution) throw error;
    }
    if (execution.executionStarted === false) return execution;
    if (execution.state === 'queued' && execution.ownerId === this.ownerId && !this.pending.has(execution.executionId)) {
      if (!nativeRound(execution)) this.pageRuns.set(execution.name, execution.runId);
      this.launchExecution(execution, native);
    }
    await this.wait(this.pending.get(execution.executionId), waitMs);
    const run = this.run(args.runId);
    const view = this.executionView(this.store.get('execution', execution.executionId));
    return this.withQueryReceipt(run, this.scriptResponse(run, view), view);
  }

  withQueryReceipt(run, response, view, executions) {
    if (!this.yoncodeCleanup || !view?.lookup || run.spaceOwnerId !== this.ownerId) return response;
    const receipt = queryReceipt(run, executions || this.executions(run.runId), view);
    if (!receipt) return response;
    // A short-lived launcher may exit with its resident before socket close.
    // Persist only the locator; a new step or an explicit handoff supersedes it.
    if (run.returnedQuery?.executionId !== receipt.executionId) this.store.transaction(() => {
      const current = this.run(run.runId);
      if (current.sequence !== view.sequence || current.state !== 'active' || current.feedback ||
          current.criteria.length || current.spaceOwnerId !== this.ownerId) return;
      current.returnedQuery = { sequence: view.sequence, executionId: receipt.executionId,
        state: receipt.state, hostPid: process.pid };
      this.store.put('run', current.runId, current);
    });
    return { queryReceipt: receipt, ...response };
  }

  launchExecution(execution, native) {
    const opening = !nativeRound(execution) && execution.spaceId == null;
    const pending = (async () => {
      if (opening && this.spaceStarts.size && this.lowMemory()) {
        // Snapshot predecessors before registering this promise. The durable
        // state remains queued and run_get can still observe the original ID.
        await Promise.allSettled(this.spaceStarts);
        if (this.closed) return;
        if (this.clientGone || this.disconnected) return this.failUnclaimed(execution);
      }
      const claimed = this.store.transaction(() => {
        const current = this.store.get('execution', execution.executionId);
        if (current.state !== 'queued' || current.ownerId !== this.ownerId) return false;
        current.state = 'running'; this.store.put('execution', current.executionId, current);
        return true;
      });
      if (!claimed) return;
      let result;
      const started = performance.now();
      const settle = value => {
        if (this.closed) return;
        if (['BROWSER_IDENTITY_MISMATCH', 'BROWSER_LOGIN_INTERVENTION', 'UAT_ROLE_SIGNED_OUT'].includes(value?.error?.code))
          require('./uat-route').invalidate(this, this.run(execution.runId));
        this.complete(execution.executionId, value, Math.round(performance.now() - started));
        if (this.disconnected && this.yoncodeCleanup) this.deferUnhandedSpace(execution.runId);
      };
      if (nativeRound(execution)) {
        const writer = execution.nativeWrite;
        // The provider receives its input only after we can track its exit.
        const track = pid => this.store.transaction(() => {
          const current = this.store.get('execution', execution.executionId);
          current.providerPid = pid;
          this.store.put('execution', current.executionId, current);
        });
        try { result = { state: 'succeeded', result: await native(writer ? track : undefined), executionStopped: true }; }
        catch (error) {
          const unknown = writer && !error.rejected;
          result = { state: unknown ? 'outcome_unknown' : 'failed', executionStopped: true,
            error: { code: error.code || (writer ? 'WRITE_INTERRUPTED' : 'READ_FAILED'),
              ...(error.gateway && { gateway: error.gateway }),
              message: unknown ? 'Write outcome unknown. Query the original record; do not replay.' : error.message } };
        }
        try { saveRoundResult(execution, result); }
        catch {
          result = writer
            ? { state: 'outcome_unknown', executionStopped: true,
                error: { code: 'WRITE_RECEIPT_FAILED', message: 'Missing write receipt. Read back the target; do not replay.' } }
            : { state: 'failed', executionStopped: true,
                error: { code: 'READ_RECEIPT_FAILED', message: 'Could not store the query receipt.' } };
        }
        settle(result);
        return;
      }
      try {
        const pinned = this.run(execution.runId);
        const resources = {
          prior: pinned.pageResources,
          pressure: this.reclaimPressure(),
          canCollect: execution.purpose === 'observe' && !execution.protectPages &&
            !execution.resumeAfterUserAction && !pinned.lastWriteSequence && !pinned.continuedFromRunId &&
            !this.clientGone && !this.disconnected && this.pending.size === 0
        };
        result = await this.ego.run({ ...execution, resources, runUrl: pinned.url, accountProfileId: pinned.accountProfileId }, settle);
      } catch (error) { result = { state: 'outcome_unknown', executionStopped: false,
        error: { code: error.code || 'EGO_ADAPTER_FAILED', message: error.message } }; }
      settle(result);
    })().finally(() => {
      this.pending.delete(execution.executionId);
      if (opening) this.spaceStarts.delete(pending);
    });
    if (opening) this.spaceStarts.add(pending);
    this.pending.set(execution.executionId, pending);
    pending.catch(error => process.stderr.write(`Execution persistence failed: ${error.message}\n`));
  }

  complete(executionId, result, adapterMs) {
    const started = performance.now();
    return this.store.transaction(() => {
      const execution = this.store.get('execution', executionId);
      if (!execution || ['succeeded', 'failed'].includes(execution.state)) return;
      if (!result || !['succeeded', 'failed', 'outcome_unknown'].includes(result.state)) throw problem('EGO_RESULT_INVALID', 'Adapter returned an invalid execution state');
      const { records: networkRecords, ...capture } = result.networkCapture || {};
      const networkCapture = result.networkCapture ? capture : execution.networkCapture ?? null;
      if (execution.state === 'outcome_unknown' && result.state === execution.state &&
        execution.executionStopped === (result.executionStopped === true) &&
        isDeepStrictEqual(execution.error, result.error || null) &&
        (result.spaceId == null || result.spaceId === execution.spaceId) &&
        isDeepStrictEqual(execution.observationTrace ?? null, result.observationTrace ?? null) &&
        isDeepStrictEqual(execution.networkCapture ?? null, networkCapture)) return;
      const run = this.run(execution.runId);
      // Restore step discovery only for the current, unhanded round. A
      // definitive execution result still does not certify business success.
      if (execution.state === 'outcome_unknown' && result.state !== 'outcome_unknown' &&
          run.state === 'needs_verification' && !run.feedback && !run.cleanup.afterSessionEnd &&
          run.sequence === execution.sequence && !this.executions(run.runId).some(previous =>
            previous.sequence < execution.sequence && previous.state === 'outcome_unknown' && !previous.resolution)) {
        run.state = 'active';
      }
      // Materialized results can arrive for an abandoned execution at the same sequence.
      if (run.feedback?.source === 'eval_pending') archiveHandoff(run);
      if (!execution.networkCapture && Array.isArray(networkRecords)) for (const payload of networkRecords) {
        this.record(run, executionId, 'network', payload, 'ego-page');
      }
      Object.assign(execution, { state: result.state, result: result.result ?? null,
        error: result.error || null, executionStopped: result.executionStopped === true,
        memoStats: typeof result.memo === 'string' ? result.memo : null,
        observationTrace: result.observationTrace ?? null,
        ...(result.browserSession ? { browserSession: result.browserSession } : {}),
        ...(result.pagePreparation ? { pagePreparation: result.pagePreparation } : {}),
        networkCapture,
        recovery: recoveryFor(result.error),
        finishedAt: this.now() });
      if (execution.pagePreparation) this.record(run, executionId, 'incident', {
        type: 'page-preparation', ...execution.pagePreparation });
      if (result.spaceId != null) { execution.spaceId = result.spaceId; run.spaceId = result.spaceId; }
      if (!nativeRound(execution) && result.executionStopped && run.sequence === execution.sequence) {
        // Do not carry idle time across a failure, an unknown outcome or tab rotation.
        run.pageResources = result.state === 'succeeded' ? result.pageUsage?.pages : undefined;
        if (result.pageUsage?.resourcesUnavailable) this.pageStats.unavailable++;
        for (const sample of run.pageResources || []) {
          if (sample.heapBytes != null) this.pageStats.checks++;
          if (sample.unavailable) this.pageStats.unavailable++;
          if (sample.collected) this.pageStats.collections++;
          if (sample.collected && sample.afterBytes != null) {
            this.pageStats.measuredPairs++;
            this.pageStats.heapDeltaBytes += sample.heapBytes - sample.afterBytes;
          }
        }
        if (result.pageUsage) {
          execution.pageUsage = result.pageUsage;
          run.agentPages = result.pageUsage.agentPages;
          if (result.pageUsage.defaultPage) {
            run.pageLabel = result.pageUsage.defaultPage;
            if (result.pageUsage.closed.includes(run.scriptContext?.pageLabel)) delete run.scriptContext;
          }
        } else if (run.spaceId != null) {
          run.agentPages = run.reservedPages ?? run.agentPages ?? 1;
        }
        delete run.reservedPages;
      }
      if (result.state === 'succeeded' && execution.memo !== false && result.pageContext) {
        const url = URL.parse(result.pageContext.url);
        execution.pageMemos = [];
        const runUrl = new URL(run.url);
        if (url && ['http:', 'https:'].includes(url.protocol) &&
            (run.domain_tag ? url.origin === runUrl.origin : url.hostname === runUrl.hostname)) {
          execution.pageMemos = this.memory.pageMemos(url, result.pageContext.dialogTitle, run.domain_tag);
          execution.memoPageLabel = result.pageContext.pageLabel || execution.pageLabel;
        }
      }
      if (result.state === 'succeeded' && execution.purpose === 'observe' && !execution.observationId && readbackUsable(result.result)) {
        const observationId = this.id();
        execution.observationId = observationId;
        const observation = { observationId, runId: run.runId, executionId,
          sequence: execution.sequence, observedAt: this.now(), value: result.result ?? null };
        this.store.put('observation', observationId, observation);
        this.record(run, executionId, 'observation', observation);
      }
      if (Array.isArray(result.result?.evidence)) for (const item of result.result.evidence) {
        if (item && ['network', 'dom'].includes(item.kind)) this.record(run, executionId, item.kind, item.payload || item);
      }
      if (execution.scriptCache) {
        const observed = result.result;
        if (result.state === 'succeeded' && observed && typeof observed === 'object') {
          run.scriptContext = { ...run.scriptContext,
            ...(typeof observed.url === 'string' ? { url: observed.url } : {}),
            ...(Object.hasOwn(observed, 'node') ? { node: observed.node || '' } : {}) };
        }
        this.record(run, executionId, 'incident', { type: 'script-cache', phase: 'result',
          ...execution.scriptCache, executionState: result.state, pageResult: small(observed), error: execution.error });
        if (execution.error || observed?.state === 'unknown') this.record(run, executionId, 'incident', {
          type: 'script-cache', phase: 'fallback', ...execution.scriptCache,
          reason: observed?.reason || execution.error?.code || 'page_state_unknown' });
      }
      if (result.state === 'outcome_unknown') run.state = 'needs_verification';
      if (/USER_IN_CONTROL|TASK_SPACE_INACTIVE|TASK_SPACE_UNAVAILABLE/.test(result.error?.code || '')) run.state = 'awaiting_user';
      run.updatedAt = this.now();
      this.store.put('execution', executionId, execution);
      this.store.put('run', run.runId, run);
      this.record(run, executionId, 'execution', { phase: 'result', state: execution.state,
        adapterMs, setupMs: result.timings?.setupMs, scriptMs: result.timings?.scriptMs, captureMs: result.timings?.captureMs,
        persistBeforeResultMs: Math.round(performance.now() - started),
        sequence: execution.sequence, observationId: execution.observationId, error: execution.error });
      return execution;
    });
  }

  executionView(execution) {
    const { code, args, result, pageMemoRead, mdfLookup, ...view } = execution;
    const body = executionResult(execution);
    const decision = mdfLookup ? lookupView(execution, this.run(execution.runId), body) : {};
    return { ...view, ...decision, result: body,
      ...(execution.directory ? { resultArtifact: path.join(execution.directory, 'result.json') } : {}) };
  }
  executionStatus(execution, run) {
    const { purpose, sequence, pageLabel, spaceId, observationId, error, recovery,
      pageMemos, networkCapture, programWarnings, directory } = execution;
    const body = executionResult(execution);
    return { ...executionReference(execution), purpose, sequence, pageLabel, spaceId,
      ...lookupView(execution, run, body), result: body,
      observationId, error, recovery, pageMemos, networkCapture, programWarnings,
      ...(execution.pageUsage ? { pageUsage: execution.pageUsage } : {}),
      ...(directory ? { resultArtifact: path.join(directory, 'result.json') } : {}) };
  }
  executionSummary(execution) {
    return { ...executionReference(execution), purpose: execution.purpose, sequence: execution.sequence,
      observationId: execution.observationId, error: execution.error, recovery: execution.recovery,
      programWarnings: execution.programWarnings,
      resultAvailable: execution.result !== undefined && execution.result !== null,
      details: { tool: 'run_get', arguments: { runId: execution.runId,
        executionId: execution.executionId, view: 'status' } } };
  }
  recalledForEdition(run) {
    return run.recalledMemory?.domain_tag === run.domain_tag ? run.recalledMemory : undefined;
  }
  async wait(pending, waitMs = this.waitMs) {
    if (!pending || waitMs <= 0) return;
    let timer;
    try {
      await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
    } finally {
      clearTimeout(timer);
    }
  }
  async get(args) {
    if (args.ifChangedSince !== undefined && args.view !== 'summary') throw problem('INVALID_ARGUMENT',
      'ifChangedSince is only supported with view:"summary".');
    if (args.view === 'summary' && args.cursor !== undefined) throw problem('INVALID_ARGUMENT',
      'Use executionId or limit with view:"summary"; cursor is for evidence pagination in view:"status" or evidence_query.');
    if (args.waitMs) {
      if (!args.executionId) throw problem('INVALID_ARGUMENT', 'Provide the original executionId with waitMs.');
      const execution = this.store.get('execution', args.executionId);
      if (!execution || execution.runId !== args.runId) throw problem('EXECUTION_NOT_FOUND', 'Execution does not belong to this run');
      await this.wait(this.pending.get(args.executionId), args.waitMs);
    }
    const run = await this.refresh(args.runId);
    let executions = this.executions(run.runId);
    const allExecutions = executions;
    const executionCount = executions.length;
    const progress = acceptanceProgress(run.criteria || [], executions, run.lastWriteSequence, run.steps);
    if (args.executionId) {
      executions = executions.filter(e => e.executionId === args.executionId);
      if (!executions.length) throw problem('EXECUTION_NOT_FOUND', 'Execution does not belong to this run');
    } else executions = executions.slice(-(args.limit || (args.view === 'summary' ? 1 : 30)));
    if (args.view === 'summary') {
      const executionStates = {};
      for (const execution of allExecutions) executionStates[execution.state] = (executionStates[execution.state] || 0) + 1;
      const summary = { runId: run.runId, view: 'summary', state: run.state, ...edition(run.domain_tag),
        outcome: run.outcome, reviewState: this.reviewState(run), executionCount, executionStates,
        returnedExecutionCount: executions.length, hasMoreExecutions: executions.length < executionCount,
        acceptanceProgress: progress, executions: executions.map(e => this.executionSummary(e)) };
      const changeToken = fingerprint(summary);
      if (args.ifChangedSince === changeToken) return { runId: run.runId, view: 'summary', notModified: true, changeToken };
      return { ...summary, changeToken };
    }
    const readbacks = run.feedback ? { readbacks: this.criterionReadbacks(run) } : {};
    if (args.view === 'status') {
      let evidence;
      if (args.cursor !== undefined) {
        const { records, nextCursor, hasMore } = this.store.query({
          runId: run.runId, executionId: args.executionId, after: args.cursor, limit: args.limit || 30
        });
        evidence = { nextCursor, hasMore, refs: records.map(({ recordId, executionId, kind, cursor }) =>
          ({ recordId, executionId, kind, cursor })) };
      }
      const completeReadback = executionCount === executions.length && !args.executionId && run.outcome === 'succeeded' &&
        readbacks.readbacks?.length && readbacks.readbacks.every(ref => ref.afterLastWrite && ref.matchesExpected);
      const rounds = executions.map(e => this.executionStatus(e, run));
      return this.withQueryReceipt(run, { runId: run.runId, state: run.state, ...edition(run.domain_tag), spaceId: run.spaceId,
        outcome: run.outcome, reviewState: this.reviewState(run), executionCount, acceptanceProgress: progress, ...readbacks,
        executions: rounds, ...(evidence ? { evidence } : {}),
        ...(completeReadback ? { next: '已有全部轮次结果、观察 ID 和最终验收引用；如果这些字段已回答本题，直接答复，不再逐轮查询。' } : {}) },
        rounds.at(-1), allExecutions);
    }
    const records = this.store.query({ runId: run.runId, after: args.cursor || 0, limit: args.limit || 30 });
    const { finishArguments, recalledMemory, ...publicRun } = run;
    const rounds = executions.map(e => this.executionView(e));
    const response = this.scriptResponse(run, { ...publicRun, recalledMemory: this.recalledForEdition(run),
      reviewState: this.reviewState(run), executionCount, acceptanceProgress: progress, executions: rounds,
      ...readbacks,
      ...records, records: records.records.map(r => ({ ...edition(run.domain_tag), ...r, payload: small(r.payload) })),
      gaps: this.gaps(run.runId, args.executionId) });
    return this.withQueryReceipt(run, response, rounds.at(-1), allExecutions);
  }

  // A finish acknowledgement must stay inside the MCP response budget. The same
  // object is serialized twice (content text and structuredContent), so returning
  // the full run here doubles a multi-kilobyte payload. Keep status, feedback and
  // acceptance, and point at run_get for the complete evidence. Operator text
  // (note, handoff prose, observed values) is echoed in full only when it fits.
  finishResult(run, envelopeId) {
    const withinBudget = data => finishWireBytes(data, envelopeId) <= FINISH_RESPONSE_BUDGET;
    const executions = this.executions(run.runId);
    const cleanup = run.cleanup || {};
    const readbacks = run.feedback ? this.criterionReadbacks(run) : [];
    const progress = acceptanceProgress(run.criteria || [], executions, run.lastWriteSequence, run.steps);
    const compactProgress = { observations: progress.observations,
      criteria: progress.criteria.map(({ criterionId, status, observationId }) =>
        ({ criterionId, status, ...(observationId ? { observationId } : {}) })) };
    const base = {
      runId: run.runId,
      state: run.state,
      ...edition(run.domain_tag),
      spaceId: run.spaceId,
      outcome: run.outcome,
      reviewState: this.reviewState(run),
      executionCount: executions.length,
      acceptanceProgress: progress,
      cleanup: { state: cleanup.state, error: cleanup.error ?? null,
        ...(typeof cleanup.finishDispatched === 'boolean' ? { finishDispatched: cleanup.finishDispatched } : {}),
        executionStopped: Boolean(cleanup.executionStopped), dueAt: cleanup.dueAt ?? null },
      details: { tool: 'run_get', arguments: { runId: run.runId } },
      next: 'This is a bounded acknowledgement. Read the complete run, executions and evidence with run_get; do not replay run_finish.'
    };
    // Every candidate is measured against the complete JSON-RPC line with the
    // actual id. Prefer the richest representation that fits; each step drops
    // only duplicated or re-readable detail.
    const candidates = run.feedback ? [
      { ...base, feedback: run.feedback, readbacks },
      { ...base, feedback: boundedFeedback(run.feedback, run.runId),
        readbacks: readbacks.map(readback => boundedReadback(readback)) },
      { ...base, feedback: boundedFeedback(run.feedback, run.runId), readbacks: [] },
      { ...base, acceptanceProgress: compactProgress,
        feedback: boundedFeedback(run.feedback, run.runId), readbacks: [] },
      { ...base, acceptanceProgress: compactProgress,
        feedback: boundedFeedback(run.feedback, run.runId, { verification: 'distinct' }), readbacks: [] },
      { ...base, acceptanceProgress: compactProgress,
        feedback: boundedFeedback(run.feedback, run.runId, { verification: 'summary' }), readbacks: [] }
    ] : [base];
    for (const candidate of candidates) if (withinBudget(candidate)) return candidate;
    // Terminal state and the run_get locator are irreducible. If the request id
    // alone makes even this too large, say so instead of pretending the wire
    // budget was met.
    const irreducible = { runId: run.runId, state: run.state, outcome: run.outcome, details: base.details };
    const compactCleanup = {
      state: cleanup.state,
      ...(typeof cleanup.finishDispatched === 'boolean' ? { finishDispatched: cleanup.finishDispatched } : {}),
      ...(typeof cleanup.executionStopped === 'boolean' ? { executionStopped: cleanup.executionStopped } : {}),
      ...(cleanup.error ? { error: {
        ...(typeof cleanup.error.code === 'string' ? { code: cleanup.error.code } : {}),
        ...(typeof cleanup.error.mayHaveLateEffects === 'boolean' ? { mayHaveLateEffects: cleanup.error.mayHaveLateEffects } : {})
      } } : {})
    };
    const terminalWithCleanup = { ...irreducible, cleanup: compactCleanup };
    if (withinBudget(terminalWithCleanup)) return terminalWithCleanup;
    if (withinBudget(irreducible)) return irreducible;
    return { ...irreducible, budget: { limit: FINISH_RESPONSE_BUDGET, reason: 'request-id',
      requestIdBytes: Buffer.byteLength(JSON.stringify(envelopeId === undefined ? null : envelopeId), 'utf8'),
      minimumLineBytes: finishWireBytes(irreducible, envelopeId) } };
  }

  async finish(args, { startContinuationWindow = false, envelopeId } = {}) {
    args = { decision: 'no-change', note: 'Execution handoff', ...args };
    await this.refresh(args.runId);
    const run = this.store.transaction(() => {
      const request = this.request('run_finish', args.runId, args);
      if (request.previous) return this.run(args.runId);
      const run = this.run(args.runId);
      if (run.cleanup.afterSessionEnd) throw problem('RUN_CLOSED', 'This run belonged to an ended YonCode connection');
      if (run.feedback && run.feedback.outcome !== 'unknown') {
        if (!args.retryCleanup || !isDeepStrictEqual(finishBody(args), run.finishArguments)) throw problem('RUN_CLOSED', 'Feedback is frozen; only a matching explicit cleanup retry can follow');
        // A cleanup whose recorded error provably had no effects may be replayed even
        // when the runtime was asked for a finish: the request was refused outright.
        const replayable = run.cleanup.finishDispatched === false || run.cleanup.error?.mayHaveLateEffects !== true;
        if (run.cleanup.state !== 'failed' || !run.cleanup.executionStopped || !replayable) throw problem('CLEANUP_OUTCOME_UNKNOWN', 'Cleanup may already have been dispatched; inspect the original result instead of repeating finish');
        const executionId = this.id();
        const { attempts, ...previous } = run.cleanup;
        run.cleanup = { executionId, runId: run.runId, spaceId: run.spaceId, name: run.name,
          state: 'pending', keep: args.keepPages || [], directory: path.join(this.store.directory, 'executions', executionId),
          requestedAt: this.now(), executionStopped: false, attempts: [...(attempts || []), previous],
          ...(previous.dueAt != null ? { dueAt: previous.dueAt } : {}),
          ...(previous.checkIdlePages ? { checkIdlePages: true } : {}) };
        run.state = 'finishing';
        this.store.put('run', run.runId, run);
        this.saveRequest(request, { runId: run.runId });
        this.record(run, null, 'incident', { type: 'cleanup-retry', previousExecutionId: previous.executionId });
        return run;
      }
      if (!['succeeded', 'failed', 'unknown', 'cancelled'].includes(args.outcome)) throw problem('INVALID_ARGUMENT', 'Invalid outcome');
      if (!['confirmed', 'corrected', 'learned', 'no-change'].includes(args.decision)) throw problem('INVALID_ARGUMENT', 'Invalid memory decision');
      required(args.note, 'note');
      const executions = this.executions(run.runId);
      const blocking = executions.filter(e => inProgress(e) || e.state === 'outcome_unknown' && !e.executionStopped);
      if (blocking.length) throw problem('RUN_BUSY', 'Wait for the listed execution to stop before handing off the run', {
        runId: run.runId, blockingExecutions: blocking.map(executionReference)
      });
      const verification = [...(args.verification || [])];
      for (const step of run.steps || []) {
        for (const ref of step.verification || []) {
          if (!verification.some(v => v.criterionId === ref.criterionId)) verification.push(ref);
        }
      }
      if (args.partialHandoff) {
        if (args.outcome !== 'unknown') throw problem('INVALID_ARGUMENT', 'partialHandoff requires outcome unknown');
        for (const step of args.partialHandoff.observedSteps) {
          const observation = this.store.get('observation', step.observationId);
          if (observation?.runId !== run.runId || !readbackUsable(observation.value)) {
            throw problem('INVALID_ARGUMENT', 'Each observed step must reference a successful observation from this run');
          }
        }
      }
      const evidenceIds = [];
      if (args.outcome === 'succeeded') {
        if (!run.criteria.length) throw problem('VERIFICATION_REQUIRED', 'Successful completion requires criteria declared in run_begin');
        const readbacks = this.criterionReadbacks(run, verification);
        for (const readback of readbacks) {
          if (!readback.afterLastWrite) throw problem('VERIFICATION_REQUIRED',
            `Provide an independent observation after the last write for ${readback.criterionId}`, { runId: run.runId, readbacks });
          if (!readback.matchesExpected) throw problem('VERIFICATION_FAILED',
            `Observed value does not satisfy ${readback.criterionId}`, { runId: run.runId, readbacks });
          evidenceIds.push(readback.observationId);
        }
      } else if (args.outcome !== 'unknown') evidenceIds.push(...executions.map(e => e.executionId));
      const used = args.usedMemoryIds || [];
      const memoryAtStart = this.recalledForEdition(run);
      const recalled = [...new Set([...(memoryAtStart?.domainRules || []), ...(memoryAtStart?.matches || []),
        ...executions.filter(execution => execution.domain_tag === run.domain_tag)
          .flatMap(execution => execution.pageMemos || [])].map(m => m.id))];
      for (const id of used) {
        const memory = this.memory.get(id);
        if (!matchesScope(memory, new URL(run.url), run.domain_tag)) {
          throw problem('INVALID_MEMORY', 'Used memory must match the task knowledge domain');
        }
      }
      if (args.decision === 'confirmed' && !used.length) throw problem('INVALID_MEMORY', 'confirmed requires usedMemoryIds');
      const updates = args.updates || [];
      if (['corrected', 'learned'].includes(args.decision) !== (updates.length > 0)) throw problem('INVALID_MEMORY', 'learned/corrected require updates; confirmed/no-change do not accept them');
      for (const update of updates) if (update.memoryId && !used.includes(update.memoryId)) throw problem('INVALID_MEMORY', 'Corrections must identify the used memory');
      const changedMemoryIds = this.memory.applyUpdates(run, updates, evidenceIds, args.outcome);
      if ([run.feedback, ...(run.feedbackHistory || [])].some(feedback =>
        feedback?.source === 'eval_pending' && feedback.requestId === args.requestId)) {
        throw problem('REQUEST_CONFLICT', 'Use a new requestId to replace the recovered handoff.');
      }
      archiveHandoff(run);
      run.feedback = { requestId: args.requestId, sequence: run.sequence, outcome: args.outcome, decision: args.decision,
        ...(args.partialHandoff ? { partialHandoff: args.partialHandoff } : {}),
        verification, note: args.note, usedMemoryIds: used, recalledMemoryIds: recalled,
        changedMemoryIds, resolvedUnknownExecutions: args.outcome === 'succeeded' ? executions.filter(e => e.state === 'outcome_unknown').map(e => e.executionId) : [],
        submittedAt: this.now() };
      run.outcome = args.outcome;
      delete run.returnedQuery;
      run.finishArguments = finishBody(args);
      if (args.outcome === 'unknown') {
        if (run.state !== 'awaiting_user') run.state = 'needs_verification';
        run.cleanup = { state: 'not_requested' };
      } else if (run.spaceId == null) {
        run.state = args.outcome === 'succeeded' ? 'completed' : args.outcome;
        run.cleanup = { state: 'not_needed' };
      } else {
        const defer = this.yoncodeCleanup;
        const releaseIdle = args.keepPages?.length === 0 && run.state !== 'awaiting_user' &&
          !executions.some(e => e.state === 'outcome_unknown' && !e.resolution);
        const releaseNow = defer && releaseIdle && run.spaceOwnerId === this.ownerId &&
          run.reservedPages == null && this.lowMemory();
        run.state = defer ? (args.outcome === 'succeeded' ? 'completed' : args.outcome) : 'finishing';
        const executionId = this.id();
        run.cleanup = { executionId, runId: run.runId, spaceId: run.spaceId, name: run.name,
          state: defer ? 'deferred' : 'pending', keep: args.keepPages || [],
          ...(defer ? { hostId: this.ownerId, hostPid: process.pid, releaseIdle,
            ...(releaseNow ? { dueAt: this.now(), checkIdlePages: true } :
              { dueAt: startContinuationWindow || releaseIdle ? this.now() + CLEANUP_GRACE_MS : null }) } : {}),
          directory: path.join(this.store.directory, 'executions', executionId),
          requestedAt: this.now(), executionStopped: false };
      }
      run.updatedAt = this.now();
      this.store.put('run', run.runId, run);
      this.saveRequest(request, { runId: run.runId });
      this.record(run, null, 'incident', { type: 'run-feedback', ...run.feedback });
      return run;
    });
    if (run.outcome !== 'unknown') {
      this.scriptBriefings.delete(run.runId);
      this.yoncodeRuns.delete(run.runId);
    }
    if (run.cleanup.state === 'deferred') this.scheduleSpaceCleanup(run);
    if (run.cleanup.state === 'pending') this.launchCleanup(run);
    await this.wait(this.pending.get(this.run(run.runId).cleanup.executionId));
    return this.finishResult(this.run(run.runId), envelopeId);
  }

  scheduleSpaceCleanup(run) {
    if (!this.yoncodeCleanup || run.cleanup.hostId !== this.ownerId ||
        this.deferredSpaces.has(run.runId)) return;
    // A timed handoff does not need a second database visit on disconnect.
    if (run.cleanup.dueAt == null) this.deferredSpaces.add(run.runId);
    this.ensureSpaceCleanupWorker(run.runId);
    if (this.disconnected) this.noteYoncodeDisconnect(run.runId);
  }

  ensureSpaceCleanupWorker(runId) {
    this.store.transaction(() => {
      const run = this.run(runId);
      const cleanup = run.cleanup;
      if (cleanup.state !== 'deferred' || (cleanup.workerPid && hostAlive(cleanup.workerPid))) return;
      const workerPid = this.startCleanupWorker(this.store.directory, runId);
      if (!Number.isSafeInteger(workerPid) || workerPid <= 0) return;
      cleanup.workerPid = workerPid;
      this.store.put('run', runId, run);
    });
  }

  deferUnhandedSpace(runId, orphanPid) {
    const run = this.store.transaction(() => {
      const current = this.run(runId);
      const receipt = current.returnedQuery;
      if (orphanPid ? receipt?.hostPid !== orphanPid : current.spaceOwnerId !== this.ownerId) return;
      if (current.spaceId == null || current.cleanup.state !== 'not_requested' ||
          current.state !== 'active' || this.executions(runId).some(execution =>
            inProgress(execution) || execution.state === 'outcome_unknown')) return;
      const executionId = this.id();
      current.cleanup = { state: 'deferred', afterSessionEnd: true, hostId: this.ownerId, hostPid: process.pid,
        dueAt: null, executionId, runId, spaceId: current.spaceId, name: current.name, keep: [],
        directory: path.join(this.store.directory, 'executions', executionId), requestedAt: this.now(),
        executionStopped: false };
      delete current.returnedQuery;
      if (receipt?.sequence === current.sequence && !current.criteria.length && !current.feedback) {
        // A delivered display query is ready for review, not a successful
        // business acceptance. Keep the latter unknown and the raw evidence intact.
        current.state = 'lookup_returned';
        current.feedback = { requestId: 'lookup:' + receipt.executionId, sequence: current.sequence,
          source: 'mdf_lookup', outcome: 'unknown', verification: [], usedMemoryIds: [], changedMemoryIds: [],
          query: receipt, note: 'MDF readback ' + receipt.state + ' (' + receipt.executionId +
            '); review only the requested display evidence, not business acceptance.', submittedAt: this.now() };
        this.record(current, null, 'incident', { type: 'run-feedback', ...current.feedback });
      } else {
        current.state = 'needs_verification';
      }
      this.store.put('run', runId, current);
      return current;
    });
    if (!run) return;
    if (orphanPid) {
      this.noteYoncodeDisconnect(runId);
      this.ensureSpaceCleanupWorker(runId);
    } else this.scheduleSpaceCleanup(run);
  }

  noteYoncodeDisconnect(runId) {
    this.store.transaction(() => {
      const run = this.run(runId);
      if (run.cleanup.state !== 'deferred' || run.cleanup.dueAt != null) return;
      run.cleanup.disconnectedAt ??= this.now();
      this.store.put('run', runId, run);
    });
  }

  updateCleanupDeadline(runId, handoff) {
    return this.store.transaction(() => {
      const run = this.run(runId);
      if (run.cleanup.state !== 'deferred' || run.cleanup.dueAt != null) return run.cleanup;
      const cleanup = run.cleanup;
      if (handoff?.attemptId && cleanup.attemptId !== handoff.attemptId) {
        cleanup.attemptId = handoff.attemptId;
        this.store.put('run', runId, run);
      }
      let endedAt = handoff?.endedAt;
      if (endedAt == null) {
        // An unreachable Kanban is not evidence that a linked attempt ended.
        if (!handoff?.unmatched || cleanup.attemptId) return cleanup;
        if (cleanup.disconnectedAt == null && hostAlive(cleanup.hostPid)) return cleanup;
        endedAt = cleanup.disconnectedAt ?? this.now();
      }
      cleanup.dueAt = endedAt + CLEANUP_GRACE_MS;
      this.store.put('run', runId, run);
      this.record(run, run.cleanup.executionId, 'incident', { type: 'space-cleanup-deferred', dueAt: run.cleanup.dueAt });
      return run.cleanup;
    });
  }

  // The resident's cleanup loop runs on the shared host, not the original
  // MCP client. Only shorten a hand-back issued by its actual space owner.
  canShortenGrace(run) {
    const c = run.cleanup;
    return c.releaseIdle && !c.keep.length && c.hostId === run.spaceOwnerId &&
      c.hostPid === process.pid && run.reservedPages == null &&
      (this.lowMemory() || (this.now() - c.requestedAt >= SHORT_GRACE_MS && this.reclaimPressure()));
  }

  async flushDeferredCleanup(runId, { pressure = false } = {}) {
    const run = this.store.transaction(() => {
      const current = this.run(runId);
      const cleanup = current.cleanup;
      if (cleanup.state !== 'deferred' || cleanup.dueAt == null) return;
      if (pressure) {
        if (!cleanup.releaseIdle || cleanup.keep.length || current.spaceOwnerId !== this.ownerId ||
            cleanup.hostId !== this.ownerId || current.reservedPages != null) return;
        cleanup.checkIdlePages = true;
      } else if (cleanup.dueAt > this.now()) {
        if (!this.canShortenGrace(current)) return;
        cleanup.checkIdlePages = true;
        cleanup.dueAt = this.now();
      }
      current.cleanup.state = 'pending';
      this.store.put('run', runId, current);
      return current;
    });
    if (!run) return;
    this.launchCleanup(run);
    await this.pending.get(run.cleanup.executionId);
  }

  launchCleanup(run) {
    const cleanup = this.store.transaction(() => {
      const current = this.run(run.runId);
      if (current.cleanup.state !== 'pending') return null;
      current.cleanup.state = 'running'; current.cleanup.ownerId = this.ownerId;
      current.cleanup.dispatchedAt = this.now();
      this.store.put('run', run.runId, current);
      return current.cleanup;
    });
    if (!cleanup) return;
    const pending = (async () => {
      let result;
      try { result = await this.ego.finish(cleanup); }
      catch (error) { result = { state: 'outcome_unknown', executionStopped: false,
        error: { code: error.code || 'EGO_CLEANUP_FAILED', message: error.message } }; }
      if (!this.closed) this.completeCleanup(run.runId, result);
    })().finally(() => this.pending.delete(cleanup.executionId));
    this.pending.set(cleanup.executionId, pending);
    pending.catch(error => process.stderr.write(`Cleanup persistence failed: ${error.message}\n`));
  }
  completeCleanup(runId, result) {
    this.store.transaction(() => {
      const run = this.run(runId);
      if (run.cleanup.state === 'succeeded') return;
      Object.assign(run.cleanup, { state: result.state, error: result.error || null,
        executionStopped: result.executionStopped === true, finishDispatched: result.finishDispatched,
        finishedAt: this.now() });
      // 'skipped' is a settled cleanup: the space was already gone, or the user now owns
      // it, so there is nothing left to clean up and nothing left to verify.
      if (result.state === 'succeeded' || result.state === 'skipped') {
        if (run.outcome) run.state = run.outcome === 'succeeded' ? 'completed' : run.outcome;
      }
      else if (run.cleanup.dueAt == null) run.state = 'needs_verification';
      this.store.put('run', runId, run);
      this.record(run, run.cleanup.executionId, 'incident', { type: 'space-cleanup', state: result.state, error: result.error });
    });
  }

  searchMemory(args) {
    const domainTag = resolveDomainTag({ goal: args.goal, url: args.url,
      asp_project: aspProject(args.url), domain_tag: args.domain_tag });
    const memory = this.memory.search({ ...args, domain_tag: domainTag });
    const matches = this.scriptCache.match({ goal: args.goal, url: args.context?.url || args.url,
      edition: domainTag, node: args.context?.node, productVersion: args.context?.productVersion });
    const scriptCache = { matches, next: 'Read matching descriptions first; use run_begin to obtain the current version-bound invoke.script.' };
    return { scriptCache, guidance: [...matches.map(match => ({ kind: 'script', ...match })), { kind: 'memory', ...memory }], ...memory };
  }
  getMemory(args) { return this.memory.get(args.memoryId); }
  gaps(runId, executionId) {
    const executions = this.executions(runId).filter(execution => !executionId || execution.executionId === executionId);
    if (executions.length && executions.every(nativeRound)) return [];
    const attempts = executions.filter(execution => execution.networkCapture);
    const gaps = new Map();
    for (const execution of executions) {
      if (nativeRound(execution)) continue;
      const issues = execution.networkCapture?.gaps ||
        (['succeeded', 'failed', 'outcome_unknown'].includes(execution.state) ? [{ kind: 'network-round-capture-missing' }] : []);
      for (const kind of new Set(issues.map(issue => issue.kind))) {
        const entry = gaps.get(kind) || { kind, affectedExecutions: 0 };
        entry.affectedExecutions++;
        gaps.set(kind, entry);
      }
    }
    const network = attempts.length ? [] : this.store.query({ runId, executionId, kind: 'network', limit: 1 }).records;
    return [{ kind: 'per-action-not-captured', message: 'Executions record script rounds, not every inner click' },
      { kind: 'human-actions-not-captured' },
      ...(attempts.length ? [{ kind: 'network-page-session-scope',
        message: 'Capture covers the used Page sessions during each round. Worker and separate iframe sessions, other tabs, and requests or responses outside the capture window may be absent. Response bodies are outside the capture scope.' }]
        : network.length ? [{ kind: 'network-partial', message: 'Only explicitly returned network evidence was captured' }]
          : [{ kind: 'network-not-captured' }]),
      ...[...gaps.values()].map(gap => gap.kind === 'network-events-not-observed'
        ? { ...gap, message: 'No CDP network events were observed in at least one used Page session. The page may have made no requests.' }
        : gap)];
  }
  queryEvidence(args) {
    const run = this.run(args.runId);
    if (args.view && !['records', 'trace', 'api'].includes(args.view)) throw problem('INVALID_ARGUMENT', 'view must be records, trace or api');
    const page = this.store.query({ runId: args.runId, after: args.cursor || 0, limit: args.limit || 30, executionId: args.executionId });
    const records = page.records.map(r => ({ ...edition(run.domain_tag), ...r, payload: small(r.payload) }));
    const gaps = this.gaps(args.runId, args.executionId);
    if (!args.view || args.view === 'records') return { ...page, ...edition(run.domain_tag), records, gaps };
    const { buildTrace, discoverAPI } = require('./trace-engine');
    const rows = page.records.filter(r => ['network', 'dom'].includes(r.kind) || r.kind === 'execution' && r.payload.phase === 'intent').map(r => ({ ...r.payload,
      eventId: r.recordId, cursor: r.cursor, kind: r.kind === 'network' ? 'net' : 'user',
      ...(r.kind === 'dom' ? { type: 'dom-change' } : {}),
      ...(r.kind === 'execution' ? { type: 'action-start', action: 'script-round', actor: 'agent' } : {}),
      sessionId: r.runId, commandId: r.executionId, seq: r.cursor, t: r.payload.t ?? r.observedAt }));
    return { ...page, ...edition(run.domain_tag), records, projection: args.view === 'api' ? discoverAPI(rows) : buildTrace(rows),
      gaps: [...gaps, ...((args.cursor || page.hasMore) ? [{ kind: 'projection-window', message: 'This projection covers one evidence page; related records may be on another page' }] : [])] };
  }
  recipeRequestEvidence(runId) {
    const requests = [];
    const samples = new Map();
    let capturedRequests = 0;
    let cursor = 0;
    let page;
    do {
      page = this.store.query({ runId, after: cursor, kind: 'network', limit: 500 });
      cursor = page.nextCursor;
      for (const { recordId, executionId, payload } of page.records) {
        if (payload.src !== 'ego-page') continue;
        const key = JSON.stringify([executionId, payload.tabId, payload.requestId]);
        if (payload.netType === 'request') {
          capturedRequests++;
          if (requests.length >= 30) continue;
          const { method, url, queryKeys, requestShape } = payload;
          const sample = { evidenceId: recordId, executionId, method, url, queryKeys, requestShape };
          requests.push(sample);
          samples.set(key, sample);
        } else if (payload.netType === 'response' && samples.has(key)) {
          Object.assign(samples.get(key), { status: payload.status, responseEvidenceId: recordId });
        }
      }
    } while (page.hasMore);
    return { capturedRequests, requests, hasMore: capturedRequests > requests.length,
      gaps: this.gaps(runId).filter(gap => gap.kind !== 'per-action-not-captured' && gap.kind !== 'human-actions-not-captured') };
  }
  draftRecipe(args) {
    return this.store.transaction(() => {
      const request = this.request('recipe_draft', args.runId, args);
      if (request.previous) return this.store.get('draft', request.previous.draftId);
      const run = this.run(args.runId);
      required(args.name, 'name');
      const executions = this.executions(run.runId);
      const draftId = this.id();
      const recipe = args.proposedRecipe || { goal: run.goal, parameters: {}, preconditions: [],
        steps: executions.filter(e => e.purpose === 'execute' || e.businessTool).map(e => e.businessTool
          ? { tool: e.businessTool, parameterNames: Object.keys(e.args), executionId: e.executionId }
          : { intent: 'Review recorded script intent', executionId: e.executionId }),
        verify: run.criteria, traps: [] };
      const draft = { draftId, runId: run.runId, name: args.name, state: 'draft', recipe: json(recipe),
        evidence: executions.map(e => e.observationId).filter(Boolean), requestEvidence: this.recipeRequestEvidence(run.runId),
        unresolved: ['Review step intent and parameters; a draft is not verified knowledge'], createdAt: this.now() };
      this.store.put('draft', draftId, draft);
      this.saveRequest(request, { runId: run.runId, draftId });
      return draft;
    });
  }
  close() {
    if (this.closed || this.disconnected) return;
    // A lost stdio client does not cancel dispatched work. Its late result
    // still belongs to this session and may only park its own space.
    if (this.sharedSession) this.disconnected = true;
    else this.closed = true;
    try {
      for (const runId of this.yoncodeRuns) this.deferUnhandedSpace(runId);
      for (const runId of this.deferredSpaces) this.noteYoncodeDisconnect(runId);
    } finally {
      if (!this.sharedSession) this.store.close();
    }
  }
}

function createService(options) { return new BrowserService(options); }
module.exports = { BrowserService, createService, problem, edition, fingerprint };
