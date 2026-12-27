import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _omp_after_import(extra_env):
    env = {k: v for k, v in os.environ.items() if k not in ("OMP_WAIT_POLICY", "VS_WHISPER_LOOP_PROFILE")}
    env.update(extra_env)
    out = subprocess.run([sys.executable, "-c", "import loop_profile, os; print(os.environ.get('OMP_WAIT_POLICY', '-'))"],
                         cwd=HERE, env=env, capture_output=True, text=True, check=True)
    return out.stdout.strip()


def test_shared_box_sets_omp_passive():
    assert _omp_after_import({"VS_WHISPER_LOOP_PROFILE": "shared_box"}) == "PASSIVE"


def test_explicit_omp_wins():
    assert _omp_after_import({"VS_WHISPER_LOOP_PROFILE": "shared_box", "OMP_WAIT_POLICY": "ACTIVE"}) == "ACTIVE"


def test_other_profiles_leave_omp_unset():
    for prof in ("", "default", "fast", "accurate"):
        assert _omp_after_import({"VS_WHISPER_LOOP_PROFILE": prof}) == "-"
