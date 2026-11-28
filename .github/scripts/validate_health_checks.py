"""Validate the committed profiles and exercise the collection scripts with synthetic data."""
import hashlib
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[2]
env = os.environ.copy()
if os.name == "nt":
    policy = Path(env.get("SUBSTORE_TEST_POLICY_PATH") or
                  Path(env.get("CODEX_HOME") or Path.home() / ".codex") / "test-memory-policy.json")
    if policy.exists():
        data = policy.read_bytes()
        if len(data) > 8192:
            raise SystemExit("Test memory policy exceeds 8 KiB")
        digest = hashlib.sha256(data).hexdigest()
        if env.get("SUBSTORE_TEST_POLICY_SHA256", digest) != digest:
            raise SystemExit("Test memory policy differs from the selected policy")
        env.update(SUBSTORE_TEST_POLICY_SHA256=digest, SUBSTORE_TEST_POLICY_PATH=str(policy))

for script, heap, timeout, args in [
    ("build_profiles.cjs", 192, 120, ["--check"]),
    ("validate_public.cjs", 192, 120, []),
    ("test_substore_unified.cjs", 64, 40, []),
]:
    subprocess.run(["node", f"--max-old-space-size={heap}", str(ROOT / ".github/scripts" / script), *args],
                   cwd=ROOT, env=env, timeout=timeout, check=True)
