#!/usr/bin/env python3
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from datetime import datetime, timezone
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("codex-model-usage.py")
spec = importlib.util.spec_from_file_location("codex_model_usage", SCRIPT)
usage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(usage)
NOW = 1796000000


def context(model="gpt-a", turn="turn-a"):
    return {"type": "turn_context", "payload": {"model": model, "turn_id": turn}}


def counters(inputs=100, cached=20, outputs=10):
    return {"input_tokens": inputs, "cached_input_tokens": cached, "output_tokens": outputs,
            "reasoning_output_tokens": outputs, "total_tokens": inputs + outputs}


def event(at, total=None, last=None):
    total = counters() if total is None else total
    return {"timestamp": datetime.fromtimestamp(at, timezone.utc).isoformat(), "type": "event_msg", "payload": {
        "type": "token_count", "info": {"total_token_usage": total, "last_token_usage": total if last is None else last},
    }}


class CodexModelUsageTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.root = self.base / "codex"
        self.cache = self.base / "cache/tokens.json"

    def write(self, records, name="sessions/one.jsonl", append=False):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a" if append else "w") as stream:
            for record in records:
                stream.write(json.dumps(record) + "\n")
        os.utime(path, (NOW, NOW))
        return path

    def collect(self, *starts):
        return usage.collect(self.root, self.cache, list(starts or [NOW - 100]), NOW)

    def test_independent_windows_models_and_duplicate_snapshots(self):
        self.write([context(), event(NOW - 90), event(NOW - 89),
                    event(NOW - 80, counters(150, 30, 15)), context("gpt-b", "turn-b"),
                    event(NOW - 70, counters(250, 80, 25))])
        self.assertEqual(self.collect(NOW - 100, NOW - 75), [{"gpt-a": 135, "gpt-b": 60}, {"gpt-b": 60}])
        self.assertEqual(self.collect(NOW - 75), [{"gpt-b": 60}])

    def test_inherited_totals_do_not_charge_parent_history_to_child(self):
        self.write([context(), event(NOW - 90, counters(10000, 8000, 1000), counters(100, 80, 10)),
                    event(NOW - 80, counters(10050, 8040, 1005), counters(50, 40, 5))])
        self.assertEqual(self.collect(), [{"gpt-a": 45}])
        self.assertEqual(self.collect(NOW - 85), [{"gpt-a": 15}])

    def test_unknown_model_still_updates_cumulative_baseline(self):
        self.write([event(NOW - 90, counters(10000, 8000, 1000)), context(),
                    event(NOW - 80, counters(10050, 8010, 1005))])
        self.assertEqual(self.collect(), [{"gpt-a": 45}])

    def test_copied_history_archived_moves_and_subagents(self):
        records = [context(), event(NOW - 90)]
        source = self.write(records)
        self.write(records, "sessions/fork.jsonl")
        self.write([context("gpt-b", "child-turn"), event(NOW - 80)], "sessions/subagent.jsonl")
        self.assertEqual(self.collect(), [{"gpt-a": 90, "gpt-b": 90}])
        archived = self.root / "archived_sessions/moved.jsonl"
        archived.parent.mkdir()
        source.rename(archived)
        self.assertEqual(self.collect(), [{"gpt-a": 90, "gpt-b": 90}])

    def test_distinct_same_sized_requests_are_not_deduplicated(self):
        self.write([context(), event(NOW - 90)])
        self.write([context(turn="other-turn"), event(NOW - 90)], "sessions/other.jsonl")
        self.assertEqual(self.collect(), [{"gpt-a": 180}])

    def test_counter_reset_uses_last_usage(self):
        self.write([context(), event(NOW - 90), event(NOW - 80, counters(30, 10, 3))])
        self.assertEqual(self.collect(), [{"gpt-a": 113}])

    def test_window_boundaries_and_future_events(self):
        self.write([context(), event(NOW - 90), event(NOW - 80, counters(200, 40, 20)),
                    event(NOW + 1, counters(300, 60, 30))])
        self.assertEqual(self.collect(NOW - 80), [{"gpt-a": 90}])
        self.assertEqual(usage.collect(self.root, self.cache, [NOW - 80], NOW + 2), [{"gpt-a": 180}])

    def test_incremental_cache_reads_only_new_records(self):
        path = self.write([context(), event(NOW - 90)])
        self.assertEqual(self.collect(), [{"gpt-a": 90}])
        with patch.object(usage, "epoch", wraps=usage.epoch) as parse_time:
            self.assertEqual(self.collect(), [{"gpt-a": 90}])
            parse_time.assert_not_called()
        self.write([event(NOW - 80, counters(150, 30, 15))], append=True)
        self.assertEqual(self.collect(), [{"gpt-a": 135}])
        saved = json.loads(self.cache.read_text())
        self.assertEqual(saved["files"][str(path.resolve())]["offset"], path.stat().st_size)
        self.assertEqual(len(saved["events"]), 2)

    def test_partial_line_waits_until_complete(self):
        path = self.write([context()])
        with path.open("ab") as stream:
            stream.write(json.dumps(event(NOW - 90)).encode())
        self.assertEqual(self.collect(), [{}])
        with path.open("ab") as stream:
            stream.write(b"\n")
        self.assertEqual(self.collect(), [{"gpt-a": 90}])

    def test_truncation_and_regrown_rewrite_rebuild_the_offset(self):
        self.write([context(), event(NOW - 90), event(NOW - 80, counters(200, 40, 20))])
        self.assertEqual(self.collect(), [{"gpt-a": 180}])
        self.write([context(), event(NOW - 90)])
        self.assertEqual(self.collect(), [{"gpt-a": 90}])
        self.write([context(), event(NOW - 90), event(NOW - 70, counters(300, 60, 30)),
                    event(NOW - 60, counters(400, 80, 40))])
        self.assertEqual(self.collect(), [{"gpt-a": 360}])

    def test_earlier_window_rebuilds_pruned_history(self):
        old = NOW - 9 * 86400
        self.write([context(), event(old)])
        self.assertEqual(self.collect(), [{}])
        self.assertEqual(self.collect(old), [{"gpt-a": 90}])

    def test_changed_codex_home_invalidates_cached_events(self):
        self.write([context(), event(NOW - 90)])
        self.assertEqual(self.collect(), [{"gpt-a": 90}])
        self.root = self.base / "another-codex"
        self.write([context("gpt-b"), event(NOW - 90)])
        self.assertEqual(self.collect(), [{"gpt-b": 90}])

    def test_corrupt_cache_and_bad_records_do_not_break_valid_usage(self):
        self.cache.parent.mkdir()
        self.cache.write_text("not JSON")
        self.write([context(), {"type": "event_msg", "payload": {"type": "token_count", "info": None}},
                    event(NOW - 95, {"input_tokens": "bad", "output_tokens": 1}), event(NOW - 90)])
        self.assertEqual(self.collect(), [{"gpt-a": 90}])
        state = json.loads(self.cache.read_text())
        state["events"]["bad"] = ["bad timestamp", {}, -1]
        next(iter(state["files"].values()))["total"] = 12
        self.cache.write_text(json.dumps(state))
        self.write([event(NOW - 80, counters(150, 30, 15), counters(50, 10, 5))], append=True)
        self.assertEqual(self.collect(), [{"gpt-a": 135}])

    def test_cache_write_failure_keeps_counts_usable(self):
        self.write([context(), event(NOW - 90)])
        with patch.object(usage.tempfile, "NamedTemporaryFile", side_effect=PermissionError):
            self.assertEqual(self.collect(), [{"gpt-a": 90}])

    def test_failed_cache_rename_and_cleanup_keep_counts_usable(self):
        self.write([context(), event(NOW - 90)])
        unlink = Path.unlink

        def fail_temporary(path, *args, **kwargs):
            if path.parent == self.cache.parent and path != self.cache:
                raise PermissionError("temporary cache cannot be removed")
            return unlink(path, *args, **kwargs)

        with patch.object(usage.os, "replace", side_effect=PermissionError), patch.object(Path, "unlink", new=fail_temporary):
            self.assertEqual(self.collect(), [{"gpt-a": 90}])
        self.assertFalse(self.cache.exists())

    def test_cache_contains_usage_metadata_not_conversation_content(self):
        self.write([context(), {"type": "response_item", "payload": {"content": "PRIVATE_PROMPT"}}, event(NOW - 90)])
        self.assertEqual(self.collect(), [{"gpt-a": 90}])
        serialized = self.cache.read_text()
        self.assertNotIn("PRIVATE_PROMPT", serialized)
        self.assertNotIn("response_item", serialized)
        self.assertNotIn("content", serialized)

    def test_cli_honors_codex_home_and_has_no_network_or_codex_commands(self):
        stamp = int(time.time()) - 10
        self.write([context(), event(stamp)])
        env = {**os.environ, "CODEX_HOME": str(self.root), "HOME": str(self.base)}
        result = subprocess.run([sys.executable, "-I", str(SCRIPT), str(stamp - 10)],
                                env=env, capture_output=True, text=True, check=True)
        self.assertEqual(json.loads(result.stdout), [{"gpt-a": 90}])
        for argument in ["nan", "inf", "-1", "bad"]:
            result = subprocess.run([sys.executable, "-I", str(SCRIPT), argument], env=env, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
        self.assertEqual(usage.collect(self.root, self.cache, [], NOW), [])


if __name__ == "__main__":
    unittest.main()
