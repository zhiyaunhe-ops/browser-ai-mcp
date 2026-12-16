"""Local, read-only Bangkok-day Browser AI evidence export. No message/body passthrough."""
import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import tempfile
from statistics import median
from zipfile import ZipFile, ZIP_DEFLATED

BKK = timezone(timedelta(hours=7))
DAY = timedelta(days=1)
ERRORS = set("""EGO_EXECUTION_FAILED PROFILE_MISMATCH BROWSER_SITE_MISMATCH ERR_ASSERTION
EGO_PAGE_EVALUATION_TIMED_OUT EGO_TIMEOUT EGO_API_CONTRACT EGO_INVALID_ARGUMENT
EGO_PAGE_DIALOG_OPENED EGO_PROFILE_NOT_FOUND EGO_TASK_SPACE_INACTIVE EGO_PROCESS_UNCONFIRMED
EGO_RESULT_INVALID EGO_RESULT_MISSING EGO_RESULT_MISMATCH EGO_PROCESS_ERROR
DISPATCH_NOT_STARTED EGO_PREPARATION_FAILED EGO_ADAPTER_FAILED EGO_TASK_SPACE_IDENTITY_CHANGED
EGO_TASK_SPACE_PROTECTED EGO_TASK_SPACE_USER_IN_CONTROL CONFIG_CONFLICT
CONFIG_HOST_MISMATCH CONFIG_READONLY_HOST UNSUPPORTED_CONFIG_APPLY NCC_SESSION_EXPIRED
BROWSER_LOGIN_UNCONFIRMED BROWSER_LOGIN_INTERVENTION BROWSER_IDENTITY_MISMATCH
BROWSER_BINDING_INVALID UAT_ROLE_SIGNED_OUT""".split())
VALUES = {
    'phase': 'intent result fallback match inject use',
    'type': 'run-begin run-feedback step-begin script-cache space-cleanup space-cleanup-deferred space-continuation outcome-resolution cleanup-retry page-preparation',
    'purpose': 'observe execute',
    'state': 'succeeded failed skipped outcome_unknown running queued deferred pending',
    'method': 'GET POST PUT DELETE PATCH HEAD OPTIONS',
    'netType': 'request response failed',
    'resourceType': 'Fetch XHR Document Other',
    'src': 'ego-page',
}
LOG = re.compile(r'^(\d\d:\d\d:\d\d\.\d{3}) \[([^\]]+)\] (INFO|WARN|ERROR|DEBUG)\s+([\w.]+) -- (.*)$')


def native(row, link):
    p = row['payload']
    event = dict(kind=row['kind'], source='browser-ai-native', component='browser-ai',
                 at=datetime.fromtimestamp(row['observedAt']/1000, BKK).isoformat(),
                 received_at=datetime.fromtimestamp(row['receivedAt']/1000, BKK).isoformat())
    for key, name in [('recordId', 'record'), ('runId', 'run'), ('executionId', 'execution'),
                      ('residentId', 'resident'), ('clientId', 'client')]:
        if row.get(key):
            event[name+'_link'] = link(row[key])
    for key in ('requestId', 'observationId'):
        if p.get(key):
            event[key+'_link'] = link(p[key])
    for key, allowed in VALUES.items():
        if p.get(key) in allowed.split():
            event[key] = p[key]
    for key in ('status', 'sequence', 'matchMs', 'adapterMs', 'setupMs', 'scriptMs', 'captureMs', 'persistBeforeResultMs'):
        if type(p.get(key)) is int and 0 <= p[key] < 2**31:
            event[key] = p[key]
    if row.get('captureSource') == 'ego-page':
        event['captureSource'] = 'ego-page'
    if isinstance(p.get('queryKeys'), list):
        event['query_key_count'] = len(p['queryKeys'])
    if isinstance(p.get('error'), dict):
        code = p['error'].get('code')
        event['error_code'] = code if isinstance(code, str) and code in ERRORS else 'other'
    if event.get('type') == 'script-cache':
        phase = p.get('phase')
        if phase == 'match':
            event['match_count'] = len(p['matches'])
        elif phase == 'fallback':
            reason = p.get('reason')
            if not row.get('executionId'):
                category = 'briefing_required'
            elif p.get('digest'):
                category = 'script_result_fallback'
            elif reason == 'no_matching_package':
                category = 'no_matching_package'
            else:
                category = 'caller_selected_code'
            event['reason'] = category
    return event


def classify(logger, msg):
    if logger == 'McpConnection' and "name='browser-ai'" in msg:
        match = re.match(r"MCP connection (started|finished) name='browser-ai' transport='(stdio|sse|http)'", msg)
        if match:
            fields = dict(component='mcp-connection', event='connect_'+match[1], transport=match[2])
            elapsed = re.search(r'\belapsedMs=(\d+)\b', msg)
            if elapsed:
                fields['elapsedms'] = int(elapsed[1])
            status = re.search(r'\bstatus=(success|failed|failure|error|timeout)\b', msg)
            if status:
                fields['status'] = status[1]
            return fields
    if logger == 'StdioMcpClient':
        if msg.startswith("MCP client 'browser-ai' disconnected"):
            return dict(component='stdio-client', event='disconnect')
        if msg.startswith("MCP client 'browser-ai' connected"):
            return dict(component='stdio-client', event='tools_discovered')
    if logger in ('HookManager', 'ToolExecutor') and 'require-ego-lite.ps1' in msg and 'Hook timed out' in msg:
        return dict(component='powershell-hook', event='hook_timeout' if logger == 'HookManager' else 'tool_blocked',
                    hook='require-ego-lite')
    if logger in ('HookManager', 'ToolExecutor') and ('YONBIP_MCP_REQUIRED:' in msg or 'Blocked by YonCode browser policy:' in msg):
        return dict(component='powershell-hook', event='policy_denied' if logger == 'HookManager' else 'tool_blocked',
                    hook='yonbip-mcp-required' if 'YONBIP_MCP_REQUIRED:' in msg else 'require-ego-lite')
    if not re.search(r'\b(?:browser[- ]ai|ego[- ]lite)\b|mcp__browser-ai__', msg, re.I):
        return
    if logger == 'ToolExecutor' and msg.startswith('Tool input validation failed:'):
        tool = re.search(r'tool=(PowerShell|Read|mcp|mcp__browser-ai__(?:run_get|run_begin|run_finish|product_tools|browser_run)),', msg)
        fields = dict(component='tool-executor', event='input_validation', tool=tool[1] if tool else 'other')
        problem = re.search(r'error=(Unexpected field|Missing required field): (waitMs|waitForMs|suiteNote|server_name|argv|list)\b', msg)
        if problem:
            fields.update(reason=problem[1], field=problem[2])
        elif 'error=PowerShellTool captures output streams separately' in msg:
            fields['reason'] = 'stream_redirection'
        return fields
    if logger == 'GlobTool' and msg.startswith('Glob failed:'):
        return dict(component='file-search', event='glob_failed')
    if logger in ('McpConnection', 'StdioMcpClient', 'ToolExecutor', 'HookManager'):
        return dict(component=logger, event='unclassified')


def transport(logs, start, end, link, gaps):
    events, stops = [], []
    files = sorted(logs.glob(f'agent.{start.date()}.*.log.gz'))
    current = logs/'agent.log'
    if current.exists() and datetime.fromtimestamp(current.stat().st_mtime, BKK).date() == start.date():
        files.append(current)
    if not files:
        gaps.append('No dated YonCode agent log available for this day.')
    for file in files:
        try:
            with (gzip.open if file.suffix == '.gz' else open)(file, 'rt', encoding='utf8', errors='replace') as lines:
                for line in lines:
                    match = LOG.match(line)
                    if not match:
                        continue
                    clock, thread, level, logger, msg = match.groups()
                    if logger == 'io.undertow' and msg.startswith('stopping server: Undertow'):
                        fields = None
                    else:
                        fields = classify(logger.split('.')[-1], msg)
                        if not fields:
                            continue
                    at = datetime.fromisoformat(f'{start.date()}T{clock}+07:00')
                    if not start <= at < end:
                        continue
                    if fields is None:
                        stops.append(at)
                        continue
                    events.append(dict(kind='browser-billing-transport', source='yoncode-agent', at=at.isoformat(),
                                       level=level.lower(), thread_link=link(file.name+':'+thread), **fields))
        except (OSError, EOFError):
            gaps.append('Agent log unavailable or rotated during read; partial coverage.')
    for e in sorted(events, key=lambda r: r['at']):
        if e['event'] == 'disconnect':
            at = datetime.fromisoformat(e['at'])
            e['host_stop_within_2s'] = any(abs((t-at).total_seconds()) <= 2 for t in stops)
        yield e


def durations(values):
    times = sorted(values)
    if not times:
        return {'count': 0}
    return dict(count=len(times), median_ms=median(times), p90_ms=times[(9*len(times)-1)//10],
                max_ms=times[-1], over_10s=sum(t > 10000 for t in times))


def round_summary(rounds):
    elapsed, intervals = [], []
    by_sequence = {}
    for (run, _), pair in rounds.items():
        if 'intent' in pair:
            seq, start = pair['intent']
            by_sequence[run, seq] = pair
            if 'result' in pair and pair['result'][1] >= start:
                elapsed.append(pair['result'][1] - start)
    for (run, seq), pair in by_sequence.items():
        previous = by_sequence.get((run, seq-1))
        if previous and 'result' in previous:
            gap = pair['intent'][1] - previous['result'][1]
            if gap >= 0:
                intervals.append(gap)
    return dict(unique_executions=len(rounds), latest_states=Counter(pair.get('result', ('missing',))[0] for pair in rounds.values()),
                intent_to_latest_result=durations(elapsed), between_consecutive_rounds=durations(intervals))


def export(target, start, end, db_path, logs, low=0, high=None):
    if target.exists():
        raise FileExistsError(target)
    seed = secrets.token_bytes(32)

    def link(value):
        return hmac.new(seed, str(value).encode(), hashlib.sha256).hexdigest()[:24]

    kinds, events, reasons, skip = Counter(), Counter(), Counter(), Counter()
    gaps = []
    rounds, connects = {}, []
    coverage = dict(schema='browser-ai.diagnostics.v2', window_start=start.isoformat(),
                    window_end_exclusive=end.isoformat(), browser_cursor_low_exclusive=low,
                    kinds=kinds, events=events, fallback_reasons=reasons, skip=skip, gaps=gaps,
                    notes=['Received time selects native records. Intent to latest result by execution_link measures a round, not business acceptance.',
                           'A match is a lookup. Only use indicates cached execution. matchMs measures lookup, never the gap to fallback.',
                           'elapsedms on connect_finished is MCP startup/handshake, not billing or browser latency. Host stop proximity is not causation.',
                           'hook_timeout and tool_blocked can describe one PowerShell hook. Thread IDs are not run IDs. Unavailable links are omitted.',
                           'adapterMs includes setup, script and capture; do not add them again. Missing timings are unknown.',
                           'Only allowlisted native and YonCode markers; no raw messages, URLs, bodies or other MCP logs. Date from rotated log name or active log mtime (+07). Late writes and retired logs may be absent.'])
    low_ms, high_ms = start.timestamp()*1000, end.timestamp()*1000
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False, suffix='.tmp') as f:
        tmp = Path(f.name)
    try:
        with ZipFile(tmp, 'w', ZIP_DEFLATED, compresslevel=3) as archive:
            db = sqlite3.connect(db_path.resolve().as_uri()+'?mode=ro', uri=True)
            try:
                db.execute('pragma query_only=ON')
                maximum = db.execute('select coalesce(max(cursor),0) from evidence').fetchone()[0]
                if high is None:
                    high = maximum
                if not 0 <= low <= high <= maximum:
                    raise ValueError('Invalid evidence bounds')
                coverage['browser_cursor_high_inclusive'] = high
                with archive.open('native-events.jsonl', 'w') as output:
                    for raw, in db.execute('select json from evidence where cursor>? and cursor<=? order by cursor', (low, high)):
                        row = json.loads(raw)
                        if row.get('producerId') != 'browser-ai-mcp' or row.get('source') != 'mcp' or row.get('kind') not in ('execution','incident','network','observation'):
                            skip['other_source'] += 1
                            continue
                        if not low_ms <= row['receivedAt'] < high_ms:
                            skip['outside_window'] += 1
                            continue
                        item = native(row, link)
                        if item['kind'] == 'execution' and item.get('execution_link') and item.get('run_link'):
                            pair = rounds.setdefault((item['run_link'], item['execution_link']), {})
                            if item.get('phase') == 'intent' and 'sequence' in item:
                                pair['intent'] = item['sequence'], row['observedAt']
                            elif item.get('phase') == 'result':
                                pair['result'] = item.get('state', 'unknown'), row['observedAt']
                        kinds[item['kind']] += 1
                        if 'reason' in item:
                            reasons[item['reason']] += 1
                        output.write((json.dumps(item, separators=(',',':'))+'\n').encode())
                        coverage.setdefault('first', item['received_at'])
                        coverage['last'] = item['received_at']
            finally:
                db.close()
            with archive.open('transport-markers.jsonl', 'w') as output:
                for item in transport(logs, start, end, link, gaps):
                    kinds[item['kind']] += 1
                    events[item['event']] += 1
                    if item['event'] == 'connect_finished' and 'elapsedms' in item:
                        connects.append(item['elapsedms'])
                    if item.get('host_stop_within_2s'):
                        events['disconnect_near_host_stop'] += 1
                    output.write((json.dumps(item, separators=(',',':'))+'\n').encode())
            coverage['records'] = sum(kinds.values())
            coverage['rounds'] = round_summary(rounds)
            coverage['connection_initialization'] = durations(connects)
            archive.writestr('coverage.json', json.dumps(coverage, indent=2))
        with ZipFile(tmp) as check:
            if check.testzip() is not None:
                raise ValueError('ZIP CRC failed')
        os.link(tmp, target)
    finally:
        tmp.unlink(missing_ok=True)
    print(json.dumps(dict(path=str(target), bytes=target.stat().st_size, files=3, crc='ok', **coverage), ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rebuild', type=Path, help='Recreate a prior snapshot from its exact coverage bounds, without replacing it')
    args = parser.parse_args()
    end = datetime.now(BKK)
    start = end.replace(hour=0, minute=0, second=0, microsecond=0)
    root = Path.cwd()
    low, high = 0, None
    if args.rebuild:
        with ZipFile(args.rebuild) as old:
            info = json.loads(old.read('coverage.json'))
        start, end = map(datetime.fromisoformat, (info['window_start'], info['window_end_exclusive']))
        low, high = info['browser_cursor_low_exclusive'], info['browser_cursor_high_inclusive']
        target = root/f'BrowserAI-{start.date()}-v2.zip'
    else:
        target = root/f'BrowserAI-{start.date()}.zip'
        prior = root/f'BrowserAI-{(start-DAY).date()}.zip'
        if prior.is_file():
            with ZipFile(prior) as old:
                info = json.loads(old.read('coverage.json'))
            if datetime.fromisoformat(info['window_end_exclusive']) <= start:
                low = info['browser_cursor_high_inclusive']
    export(target, start, end, Path.home()/'.browser-ai/browser-ai.sqlite', Path.home()/'.yoncode/logs', low, high)
