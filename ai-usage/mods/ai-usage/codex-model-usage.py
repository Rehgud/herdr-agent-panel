#!/usr/bin/env python3
"""Count uncached input and output tokens per Codex model in the requested windows."""
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import time
from datetime import datetime

KEEP = 8 * 86400


class RewrittenLog(Exception):
    pass


def counts(value):
    """Read the counters needed for uncached input plus output, excluding reasoning twice."""
    if not isinstance(value, dict) or "input_tokens" not in value or "output_tokens" not in value:
        return None
    result = tuple(value.get(key, 0) for key in ("input_tokens", "cached_input_tokens", "output_tokens"))
    return result if all(type(n) is int and n >= 0 for n in result) and result[1] <= result[0] else None


def epoch(value):
    """Parse a transcript timestamp with an explicit time zone."""
    try:
        date = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return date.timestamp() if date.tzinfo else None
    except (AttributeError, TypeError, ValueError, OverflowError, OSError):
        return None


def scan_file(path, saved, events, cutoff):
    """Read complete appended records and retain only usage metadata in the cache."""
    with path.open("rb") as stream:
        def anchor(offset):
            stream.seek(max(0, offset - 64))
            return hashlib.sha256(stream.read(min(offset, 64))).hexdigest()

        offset = saved.get("offset") if isinstance(saved, dict) else None
        valid = type(offset) is int and offset >= 0 and path.stat().st_size >= offset and saved.get("anchor") == anchor(offset)
        if saved is not None and not valid:
            raise RewrittenLog
        if not valid:
            saved = {"offset": 0, "model": None, "turn": None, "total": None}
        else:
            saved = dict(saved)
        stream.seek(saved["offset"])
        raw_total = saved.get("total")
        previous = counts(dict(zip(("input_tokens", "cached_input_tokens", "output_tokens"), raw_total))) if isinstance(raw_total, (list, tuple)) and len(raw_total) == 3 else None
        while line := stream.readline():
            if not line.endswith(b"\n"):
                break
            saved["offset"] = stream.tell()
            if b'"turn_context"' not in line and b'"token_count"' not in line:
                continue
            try:
                record = json.loads(line)
            except (ValueError, UnicodeDecodeError):
                continue
            if not isinstance(record, dict) or not isinstance(record.get("payload"), dict):
                continue
            payload = record["payload"]
            if record.get("type") == "turn_context":
                if "model" in payload:
                    saved["model"] = payload["model"] if isinstance(payload["model"], str) and payload["model"] else None
                saved["turn"] = payload.get("turn_id") if isinstance(payload.get("turn_id"), str) else None
                continue
            if record.get("type") != "event_msg" or payload.get("type") != "token_count":
                continue
            info = payload.get("info")
            if not isinstance(info, dict):
                continue
            total = counts(info.get("total_token_usage"))
            if total is None:
                continue
            # A fork's first cumulative total can include its parent's entire history.
            delta = counts(info.get("last_token_usage")) if previous is None or any(a < b for a, b in zip(total, previous)) else tuple(a - b for a, b in zip(total, previous))
            previous = total
            saved["total"] = total
            stamp = epoch(record.get("timestamp"))
            model = saved.get("model")
            if not delta or not isinstance(model, str) or not model or stamp is None or stamp < cutoff:
                continue
            tokens = max(0, delta[0] - delta[1]) + delta[2]
            if not tokens:
                continue
            # Copies in forks and archived files keep the original event identity.
            identity = json.dumps([stamp, model, saved.get("turn"), total, counts(info.get("last_token_usage"))])
            key = hashlib.sha256(identity.encode()).hexdigest()
            events.setdefault(key, [stamp, model, tokens])
        saved["anchor"] = anchor(saved["offset"])
        return saved


def scan(root, files, events, cutoff):
    """Scan active and archived transcripts, reporting rewritten files to the caller."""
    updated = {}
    for folder in ("sessions", "archived_sessions"):
        for path in sorted((root / folder).rglob("*.jsonl")):
            try:
                if path.stat().st_mtime >= cutoff:
                    updated[str(path)] = scan_file(path, files.get(str(path)), events, cutoff)
            except OSError:
                continue
    return updated


def collect(root, cache, starts, now):
    """Collect per-model totals for each start time, reusing complete cached records."""
    if not starts:
        return []
    root = root.resolve()
    cutoff = min(min(starts), now - KEEP)
    try:
        state = json.loads(cache.read_text())
        if not isinstance(state, dict) or state.get("version") != 1 or state.get("root") != str(root) or not isinstance(state.get("since"), (int, float)) or not math.isfinite(state["since"]) or state["since"] > cutoff:
            state = {}
    except (OSError, ValueError):
        state = {}
    files = state.get("files", {}) if isinstance(state.get("files"), dict) else {}
    old_events = state.get("events", {}) if isinstance(state.get("events"), dict) else {}
    events = {key: value for key, value in old_events.items()
              if isinstance(value, list) and len(value) == 3 and type(value[0]) in (int, float)
              and math.isfinite(value[0]) and value[0] >= cutoff and isinstance(value[1], str)
              and type(value[2]) is int and value[2] > 0}
    try:
        updated = scan(root, files, events, cutoff)
    except RewrittenLog:
        # Removed history changes cumulative deltas, so rebuild all deduplicated events together.
        events = {}
        updated = scan(root, {}, events, cutoff)
    temporary = None
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile("w", dir=cache.parent, delete=False) as stream:
            temporary = Path(stream.name)
            json.dump({"version": 1, "root": str(root), "since": cutoff, "files": updated, "events": events}, stream)
        os.replace(temporary, cache)
    except OSError:
        pass  # Counts remain usable when the optional incremental cache cannot be saved.
    finally:
        if temporary is not None:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
    result = []
    for start in starts:
        totals = {}
        for stamp, model, tokens in events.values():
            if start <= stamp <= now:
                totals[model] = totals.get(model, 0) + tokens
        result.append(totals)
    return result


def main():
    """Print local token totals for each requested Unix start time."""
    try:
        starts = [float(value) for value in sys.argv[1:]]
        if any(not math.isfinite(value) or value < 0 for value in starts):
            raise ValueError
    except ValueError:
        sys.exit("Expected finite nonnegative Unix window start times")
    root = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex")).expanduser()
    cache = Path.home() / ".cache/ai-usage/codex-model-tokens.json"
    print(json.dumps(collect(root, cache, starts, time.time())))


if __name__ == "__main__":
    main()
