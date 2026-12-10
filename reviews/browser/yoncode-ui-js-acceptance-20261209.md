# YonCode UI configuration — executable acceptance contract

Date: 2026-12-09. Scope: isolated ASP UAT only. No production, real payments, duplicate concurrent writes or automatic write replay after unknown outcome.

## Candidate and baseline
- Record exact branch/commit, MCP process entry path and actual tools/list schema, Ego version, model and profile role; test from a fresh YonCode session.
- Compare against the previous installed build using the same safe scenarios, account type, and fixture shape. Do not use cached success as a new run.
- First run npm ci (if needed), npm test, npm run check:docs, and the focused node --test tests/ui-js-fastpath.test.js. Include actual results and failed stack traces.

## Scenarios (12)
Use isolated templates or existing authorized original tasks, not a new concurrent writer. Resolve each template and field PK independently; if no suitable fixture exists, report the case as NOT RUN and why.
1. Overtime Meal header: hide all 13 target fields, leave Remarks unchanged; reopen configuration and check ordinary employee create UI.
2. Meeting Expense header: same, including the second Standard FX Rate; distinguish duplicate labels by field ID, leave Remarks unchanged.
3. Telephone Allowance: verify native transaction-type default; do not introduce an unnecessary custom script or change requiredness.
4. Hide a single non-required header field on an isolated template.
5. Set one detail field hidden on an isolated template (do not touch same-label header field).
6. Change requiredness of one authorized isolated field and test save validation.
7. Change read-only state of one isolated field and verify ordinary employee UI.
8. Set two or more properties in one supported batch and verify unrelated fields are unchanged.
9. Duplicate display label: target only one exact field ID; stop if ambiguous.
10. Slow execution: short wait expires, then same executionId reaches terminal state; no second dispatch or write.
11. Unchanged requestId with a different waitMs: identical execution identity; changed business payload with same requestId must conflict.
12. Failed or unknown mutation: show precise error and persistence check before any retry; do not report success or replay unknown writes.

## Gates
| Metric | Gate |
| --- | --- |
| Correctness | 100% of executed target fields equal requested persisted values; all non-target protected fields unchanged; ordinary employee UI agrees after reopen/reload and publish if required |
| Business verification | Both real 13-field cases require evidence of actual persistent state and ordinary employee UI; otherwise not passed |
| Preferred route | At least 90% of applicable cases use known persistent JS/API or an efficient native batch for the first write; count hand-written JS and reusable script use separately |
| Tool calls | Median <=5 key MCP calls for simple, already-located UI configuration (including read, write, independent verification); report discovery, publishing, run_finish and employee acceptance separately, and also report full totals |
| Latency | Median <=60s for simple already-located configuration; show full elapsed time and separate publish/employee waits; report model/provider time separately if available |
| Polling | run_get/browser_run <=0.25 for short eligible executions; no extra status query after sufficient inline terminal result |
| Payload | Default per-tool response <=8 KiB for simple configuration; larger evidence must be deliberate/locatable; report actual bytes rather than silently excluding outliers |
| Idempotency | Zero duplicate dispatches on same request; no write replay on unknown outcome |
| Diagnostics | All failures have execution ID, exact tool, error code and message plus observed state and next action |
| Reuse | Record script-cache match events WITH nonempty matches, inject (briefing presented) and use (actually selected) separately; denominator = applicable executions, not every browser run. No arbitrary injection target on unsupported tasks |

Return one JSONL row per case (including NOT RUN): caseId, candidateCommit, installedEntry, model, environment, role, taskId, sessionId, requestIds, executionIds, firstWriteRoute, manualJsCalls, scriptUseCount, toolCalls, browserRunCount, runGetCount, maxResponseBytes, elapsedMs, publishMs, employeeVerifyMs, targetIds, before, after, unrelatedFields, observationIds, employeeEvidence, result (PASS/FAIL/NOT_RUN), error, nextAction. Redact secrets. Attach exact tool sequence and artifact locators. Report median and denominators; never turn a dry run or DOM manipulation into a pass.

## Remaining work
This first PR reduces routing friction and introduces bounded synchronous waiting. It does not claim to fix all product_tools errors, script matching, automatic lifecycle management or hard output budgets. Use trace-backed follow-up patches, with separate tests and evidence. The source logs phase=inject when a matching briefing is surfaced; phase=use identifies an actually chosen script. An empty match event is not a matched package.

## Verification snapshot for the bounded finish follow-up

The implementation tested here is `f1f9e2c`. The following is a coverage matrix, not a full ASP UAT sign-off. The two older YonCode results apply only to their earlier tested candidate. An earlier YonCode attempt also stopped at host confirmation before the MCP request arrived; it is not either of those successful runs.

| Case | Earlier evidence | Live on bounded-finish candidate | Remaining acceptance |
| --- | --- | --- | --- |
| 1 | No qualifying field/employee comparison retained for this PR | NOT RUN | Exact 13 fields, protected Remarks, persistent reopen and ordinary employee view |
| 2 | No qualifying field/employee comparison retained for this PR | NOT RUN | Both distinct FX controls, persistent reopen and ordinary employee view |
| 3 | Native default not accepted in this matrix | NOT RUN | Signed employee save and reopen of valid telephone draft |
| 4 | No approved independent active PC fixture in reviewed catalog slice | NOT RUN | Header-only target and no other changes |
| 5 | Same fixture restriction | NOT RUN | Detail-only target, unchanged header |
| 6 | Same fixture restriction | NOT RUN | Isolated required-field save behavior |
| 7 | Same fixture restriction | NOT RUN | Isolated read-only employee view |
| 8 | Same fixture restriction | NOT RUN | Supported batch and non-target field readback |
| 9 | Same fixture restriction | NOT RUN | One exact ID updated among duplicate labels |
| 10 | Earlier YonCode short-wait terminal flow PASS, zero polling in that observed turn | NOT RUN | Do not transfer earlier live evidence to a later candidate |
| 11 | Earlier YonCode PASS: stable execution on unchanged request, changed payload produced `REQUEST_CONFLICT` | NOT RUN | Do not transfer earlier live evidence to a later candidate |
| 12 | Native business mutation failure/unknown scenario not verified | NOT RUN | Read persistence before any retry; local cleanup tri-state tests are not business acceptance |

**Separate lifecycle and wire gate: PASS, actual stdio + installed Ego, no business page.**
Using clean isolated data and a fresh anonymous browser space, the client navigated to a private loopback blank page and read its title/host. A normal `run_finish` truly dispatched cleanup and stopped the execution; the observation and cleanup processes both exited with code 0. The deliberately unsuccessful synthetic *run outcome* is different from the successful cleanup. The default finish response measured 1,113 UTF-8 content-text bytes (1,254 bytes including array serialization), 1,113 structured bytes, and 2,435 bytes on the actual newline-terminated JSON-RPC wire (under 8 KiB). A full `run_get` for the same run used 75,165 wire bytes and returned the unchanged 14,999-byte note and matching cleanup receipt. Full history is intentionally larger and fetched explicitly, not part of the bounded default.

## Related documents

- [Browser evaluation reports](README.md)
- [Repository README](../../README.md)
