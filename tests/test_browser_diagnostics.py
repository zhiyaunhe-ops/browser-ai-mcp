import unittest

from scripts.browser_diagnostics import classify, native, round_summary


class DiagnosticsTest(unittest.TestCase):
    def test_do_not_infer_failures_from_message_words(self):
        self.assertEqual(classify('GlobTool', 'Glob failed: browser-ai/429')['event'], 'glob_failed')
        self.assertEqual(classify('ToolExecutor', 'Tool input validation failed: tool=PowerShell, '
                                  'error=PowerShellTool captures output streams separately. retry Ego Lite'),
                         dict(component='tool-executor', event='input_validation', tool='PowerShell',
                              reason='stream_redirection'))
        self.assertEqual(classify('HookManager', 'Hook timed out after 10s: require-ego-lite.ps1')['event'],
                         'hook_timeout')
        self.assertEqual(classify('HookManager', 'Hook blocked tool PowerShell: Blocked by YonCode browser policy: use Ego Lite')['event'],
                         'policy_denied')
        self.assertEqual(classify('McpConnection', "MCP connection finished name='browser-ai' "
                                  "transport='stdio' status=success elapsedMs=28504")['elapsedms'], 28504)
        self.assertIsNone(classify('McpConnection', "MCP connection finished name='other' transport='stdio'"))

    def test_redacted_execution_and_caller_reason(self):
        row = dict(recordId='r', runId='run', residentId='host', clientId='session', executionId='e',
                   receivedAt=1, observedAt=1, kind='incident',
                   payload=dict(type='script-cache', phase='fallback', reason='PRIVATE', url='PRIVATE'))
        out = native(row, lambda _: 'masked')
        self.assertNotIn('PRIVATE', str(out))
        self.assertEqual(out['reason'], 'caller_selected_code')
        self.assertEqual(out['resident_link'], 'masked')
        row.update(kind='execution', payload=dict(phase='result', state='outcome_unknown', adapterMs=99,
                   error=dict(code='PRIVATE', message='PRIVATE')))
        result = native(row, lambda _: 'masked')
        self.assertNotIn('PRIVATE', str(result))
        self.assertEqual(result['adapterMs'], 99)
        self.assertEqual(result['state'], 'outcome_unknown')
        self.assertEqual(result['error_code'], 'other')
        for code in ('BROWSER_LOGIN_UNCONFIRMED', 'BROWSER_LOGIN_INTERVENTION', 'BROWSER_IDENTITY_MISMATCH',
                     'BROWSER_BINDING_INVALID', 'UAT_ROLE_SIGNED_OUT', 'CONFIG_CONFLICT',
                     'EGO_TASK_SPACE_PROTECTED', 'EGO_TASK_SPACE_USER_IN_CONTROL'):
            row['payload'] = dict(phase='result', state='failed', error=dict(code=code, message='PRIVATE'))
            allowed = native(row, lambda _: 'masked')
            self.assertEqual(allowed['error_code'], code)
            self.assertNotIn('PRIVATE', str(allowed))

    def test_only_adjacent_same_run_pairs_contribute_to_wait(self):
        result = round_summary({('a','x'): dict(intent=(1, 100), result=('succeeded', 110)),
                                ('a','y'): dict(intent=(2, 125), result=('failed', 140)),
                                ('b','z'): dict(intent=(3, 145))})
        self.assertEqual(result['between_consecutive_rounds']['median_ms'], 15)
        self.assertEqual(result['between_consecutive_rounds']['count'], 1)
        self.assertEqual(result['latest_states']['missing'], 1)
