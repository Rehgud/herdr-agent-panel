#!/usr/bin/env python3
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import unittest
from unittest.mock import patch
from contextlib import redirect_stdout, redirect_stderr

spec = importlib.util.spec_from_file_location("codex_usage", Path(__file__).with_name("codex-usage.py"))
usage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(usage)
POPEN = subprocess.Popen
HANDSHAKE_START = """
import json, sys
request = json.loads(sys.stdin.readline())
assert request['method'] == 'initialize'
assert request['params']['clientInfo']['name'] == 'herdr_ai_usage'
print(json.dumps({'id': request['id'], 'result': {}}), flush=True)
assert json.loads(sys.stdin.readline())['method'] == 'initialized'
request = json.loads(sys.stdin.readline())
"""
HANDSHAKE = HANDSHAKE_START + "assert request['method'] == 'account/rateLimits/read'\n"
RESET_HANDSHAKE = HANDSHAKE_START + """
assert request['method'] == 'account/rateLimitResetCredit/consume'
assert request['params'] == {'creditId': 'test-reset-only', 'idempotencyKey': 'test-key-only'}
"""


class CodexUsageTest(unittest.TestCase):
    def run_server(self, script, timeout=2, reset=False):
        def start(args, **kwargs):
            self.assertEqual(args, ["codex", "app-server"])
            self.child = POPEN([sys.executable, "-u", "-c", script], **kwargs)
            return self.child

        with patch.object(usage.subprocess, "Popen", side_effect=start):
            try:
                return usage.use_reset("test-reset-only", "test-key-only", timeout=timeout) if reset else usage.read_usage(timeout=timeout)
            finally:
                self.assertIsNotNone(self.child.poll(), "app-server was left running")
                self.assertTrue(self.child.stdin.closed)
                self.assertTrue(self.child.stdout.closed)

    def test_handshake_and_quota_only_output(self):
        result = {"rateLimits": {"planType": "prolite", "primary": {"usedPercent": 15}},
                  "rateLimitsByLimitId": {"codex": {"primary": {"usedPercent": 15}}},
                  "accountId": "private", "rateLimitResetCredits": {"availableCount": 3, "credits": [
                      {"id": "reset_1", "status": "available", "title": "Full reset", "expiresAt": 1796165016},
                  ]}}
        script = HANDSHAKE + """
print(json.dumps({'method': 'account/rateLimits/updated', 'params': {}}), flush=True)
print(json.dumps({'id': 999, 'result': {}}), flush=True)
""" + f"print(json.dumps({{'id': request['id'], 'result': {result!r}}}), flush=True)\n"
        data = self.run_server(script)
        self.assertEqual(set(data), {"at", "rateLimits", "rateLimitsByLimitId", "rateLimitResetCredits"})
        self.assertIsInstance(data["at"], int)
        self.assertEqual(data["rateLimits"], result["rateLimits"])
        self.assertEqual(data["rateLimitsByLimitId"], result["rateLimitsByLimitId"])
        self.assertEqual(data["rateLimitResetCredits"], {"availableCount": 3, "credits": [
            {**result["rateLimitResetCredits"]["credits"][0], "expiresTimeZone": usage.expiry_zone(1796165016)},
        ]})

    def test_expiration_timezone_handles_dst(self):
        previous = os.environ.get("TZ")
        try:
            os.environ["TZ"] = "America/New_York"
            time.tzset()
            self.assertEqual(usage.expiry_zone(1796165016), "EST")
            self.assertEqual(usage.expiry_zone(1782942180), "EDT")
            for epoch in [None, "invalid", float("inf"), float("nan"), 1e20]:
                self.assertIsNone(usage.expiry_zone(epoch))
        finally:
            if previous is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = previous
            time.tzset()

    def test_legacy_response(self):
        data = self.run_server(HANDSHAKE + "print(json.dumps({'id': request['id'], 'result': {'rateLimits': {}}}), flush=True)\n")
        self.assertEqual(data["rateLimits"], {})
        self.assertIsNone(data["rateLimitsByLimitId"])
        self.assertIsNone(data["rateLimitResetCredits"])

    def test_errors_and_malformed_responses(self):
        for message, error in [
            ({"id": 2, "error": {"message": "not signed in"}}, RuntimeError),
            ({"id": 2, "result": None}, RuntimeError),
            ([], ValueError),
        ]:
            with self.subTest(message=message), self.assertRaises(error):
                self.run_server(HANDSHAKE + f"print({json.dumps(message)!r}, flush=True)\n")
        with self.assertRaises(ValueError):
            self.run_server(HANDSHAKE + "print('not JSON', flush=True)\n")

    def test_initialization_error(self):
        with self.assertRaises(RuntimeError):
            self.run_server("import sys; sys.stdin.readline(); print('{\"id\":1,\"error\":{}}', flush=True)")

    def test_early_exit(self):
        with self.assertRaises(RuntimeError):
            self.run_server(HANDSHAKE)

    def test_timeout_cleans_up_child(self):
        with self.assertRaises(TimeoutError):
            self.run_server(HANDSHAKE + "import time; time.sleep(30)\n", timeout=0.5)

    def test_timeout_kills_unresponsive_child(self):
        with self.assertRaises(TimeoutError):
            self.run_server(HANDSHAKE + "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(30)\n", timeout=0.5)
        self.assertEqual(self.child.returncode, -9)

    def test_reset_outcomes_use_only_the_selected_credit(self):
        for outcome in ("reset", "alreadyRedeemed", "nothingToReset", "noCredit"):
            with self.subTest(outcome=outcome):
                script = RESET_HANDSHAKE + f"print(json.dumps({{'id': request['id'], 'result': {{'outcome': {outcome!r}}}}}), flush=True)\n"
                self.assertEqual(self.run_server(script, reset=True), {"outcome": outcome})

    def test_reset_errors_are_not_retried(self):
        for response in [{"error": {"message": "failed"}}, {"result": {"outcome": "unknown"}}]:
            with self.subTest(response=response), self.assertRaises(RuntimeError):
                script = RESET_HANDSHAKE + f"print(json.dumps({{'id': request['id'], **{response!r}}}), flush=True)\n"
                self.run_server(script, reset=True)
        with self.assertRaises(TimeoutError):
            self.run_server(RESET_HANDSHAKE + "import time; time.sleep(30)\n", reset=True, timeout=0.5)

    def test_reset_requires_both_identifiers_before_starting_codex(self):
        with patch.object(usage, "request") as request:
            for credit, key in [(None, "key"), ("", "key"), (" ", "key"), ("credit", None), ("credit", "")]:
                with self.subTest(credit=credit, key=key), self.assertRaises(ValueError):
                    usage.use_reset(credit, key)
            request.assert_not_called()

    def test_cli_defaults_to_read_only(self):
        with patch.object(sys, "argv", ["codex-usage.py"]), redirect_stdout(io.StringIO()), \
                patch.object(usage, "read_usage", return_value={}) as read, patch.object(usage, "use_reset") as reset:
            usage.main()
            read.assert_called_once_with()
            reset.assert_not_called()

    def test_cli_reset_requires_explicit_flags(self):
        with patch.object(sys, "argv", ["codex-usage.py", "--use-reset", "test-reset-only", "--idempotency-key", "test-key-only"]), \
                redirect_stdout(io.StringIO()), patch.object(usage, "read_usage") as read, \
                patch.object(usage, "use_reset", return_value={"outcome": "reset"}) as reset:
            usage.main()
            read.assert_not_called()
            reset.assert_called_once_with("test-reset-only", "test-key-only")
        for flags in [["--use-reset", "test-reset-only"], ["--idempotency-key", "test-key-only"]]:
            with self.subTest(flags=flags), patch.object(sys, "argv", ["codex-usage.py", *flags]), \
                    redirect_stderr(io.StringIO()), patch.object(usage, "read_usage") as read, \
                    patch.object(usage, "use_reset") as reset, self.assertRaises(SystemExit):
                usage.main()
            read.assert_not_called()
            reset.assert_not_called()


if __name__ == "__main__":
    unittest.main()
