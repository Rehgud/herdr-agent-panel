#!/usr/bin/env python3
"""Read Codex quotas, or redeem a reset only when explicitly requested."""
import argparse
import json
import os
import selectors
import subprocess
import sys
import time
from datetime import datetime


def expiry_zone(epoch):
    """Return the local time-zone abbreviation at a reset's expiration."""
    try:
        return datetime.fromtimestamp(epoch).astimezone().tzname()
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def request(method, params=None, timeout=20):
    """Send one initialized app-server request and close the child process."""
    with selectors.DefaultSelector() as selector, subprocess.Popen(
        ["codex", "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    ) as proc:
        selector.register(proc.stdout, selectors.EVENT_READ)
        deadline = time.monotonic() + timeout
        buffer = b""

        def send(message):
            proc.stdin.write((json.dumps(message) + "\n").encode())
            proc.stdin.flush()

        def receive(request_id):
            nonlocal buffer
            while time.monotonic() < deadline:
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    message = json.loads(line)
                    if not isinstance(message, dict):
                        raise ValueError("Invalid Codex response")
                    if message.get("id") != request_id:
                        continue
                    if "error" in message or not isinstance(message.get("result"), dict):
                        raise RuntimeError("Codex quota request failed")
                    return message["result"]
                if selector.select(max(0, deadline - time.monotonic())):
                    chunk = os.read(proc.stdout.fileno(), 65536)
                    if not chunk:
                        raise RuntimeError("Codex exited before responding")
                    buffer += chunk
            raise TimeoutError("Codex quota request timed out")

        try:
            send({"id": 1, "method": "initialize", "params": {
                "clientInfo": {"name": "herdr_ai_usage", "title": "Herdr AI Usage", "version": "0.1.0"},
            }})
            receive(1)
            send({"method": "initialized", "params": {}})
            message = {"id": 2, "method": method}
            if params is not None:
                message["params"] = params
            send(message)
            return receive(2)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def read_usage(timeout=20):
    """Fetch quota data without consuming any reset credits."""
    result = request("account/rateLimits/read", timeout=timeout)
    resets = result.get("rateLimitResetCredits")
    if isinstance(resets, dict) and isinstance(resets.get("credits"), list):
        for credit in resets["credits"]:
            if isinstance(credit, dict):
                credit["expiresTimeZone"] = expiry_zone(credit.get("expiresAt"))
    return {"at": int(time.time()), "rateLimits": result.get("rateLimits"),
            "rateLimitsByLimitId": result.get("rateLimitsByLimitId"),
            "rateLimitResetCredits": resets}


def use_reset(credit_id, idempotency_key, timeout=20):
    """Redeem exactly the selected credit, using the caller's key for safe retries."""
    if not all(isinstance(value, str) and value.strip() for value in (credit_id, idempotency_key)):
        raise ValueError("A reset ID and idempotency key are required")
    result = request("account/rateLimitResetCredit/consume", {
        "creditId": credit_id, "idempotencyKey": idempotency_key,
    }, timeout=timeout)
    if result.get("outcome") not in ("reset", "alreadyRedeemed", "nothingToReset", "noCredit"):
        raise RuntimeError("Reset outcome could not be confirmed")
    return {"outcome": result["outcome"]}


def main():
    """Default to reading usage; require both explicit flags to redeem a reset."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--use-reset", metavar="CREDIT_ID")
    parser.add_argument("--idempotency-key")
    args = parser.parse_args()
    if (args.use_reset is None) != (args.idempotency_key is None):
        parser.error("--use-reset and --idempotency-key must be provided together")
    try:
        result = read_usage() if args.use_reset is None else use_reset(args.use_reset, args.idempotency_key)
        print(json.dumps(result))
    except (OSError, ValueError, RuntimeError, TimeoutError):
        sys.exit("Codex request could not be confirmed; refresh usage before retrying")


if __name__ == "__main__":
    main()
