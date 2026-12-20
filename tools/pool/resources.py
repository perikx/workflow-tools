import argparse
import json
import math
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time

import psutil

GIB = 1024 ** 3
DEFAULTS = dict(reserve_gib=2, disk_gib=2, max_cpu=90, job_gib=4, seconds=1800)


def limits(values):
    if not isinstance(values, dict) or values.keys() - DEFAULTS.keys():
        raise ValueError("Use only the documented resource limits")
    result = DEFAULTS | values
    for key, value in result.items():
        if type(value) not in (int, float) or not math.isfinite(value) or value <= 0:
            raise ValueError(f"Set a positive number for {key}")
    if result["max_cpu"] > 100:
        raise ValueError("Set max_cpu at or below 100")
    return result


def probe():
    return dict(ram=psutil.virtual_memory().available / GIB,
                disk=shutil.disk_usage(tempfile.gettempdir()).free / GIB,
                cpu=psutil.cpu_percent(interval=0.25))


def eligible(load, policy):
    return (load["ram"] >= policy["reserve_gib"] + policy["job_gib"]
            and load["disk"] >= policy["disk_gib"] and load["cpu"] <= policy["max_cpu"])


def stop(proc):
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    if proc.poll() is None:
        proc.kill()
    proc.wait()


def run(command, policy, cwd=None, output=None):
    if not eligible(probe(), policy):
        raise RuntimeError("Insufficient free resources. Retry later")
    start = time.monotonic()
    with subprocess.Popen(command, cwd=cwd, stdin=subprocess.DEVNULL, stdout=output,
                          stderr=subprocess.STDOUT, start_new_session=os.name != "nt") as proc:
        try:
            root = psutil.Process(proc.pid)
            try:
                root.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS if os.name == "nt" else 10)
            except psutil.Error:
                pass
            while proc.poll() is None:
                if time.monotonic() - start > policy["seconds"]:
                    raise TimeoutError("Job exceeded its time limit")
                try:
                    used = sum(p.memory_info().rss for p in [root, *root.children(recursive=True)])
                except psutil.NoSuchProcess:
                    continue
                if used > policy["job_gib"] * GIB:
                    raise RuntimeError("Job exceeded its memory budget")
                if psutil.virtual_memory().available < policy["reserve_gib"] * GIB:
                    raise RuntimeError("Free RAM fell below the reserve")
                if shutil.disk_usage(cwd or tempfile.gettempdir()).free < policy["disk_gib"] * GIB:
                    raise RuntimeError("Free disk space fell below the reserve")
                try:
                    proc.wait(timeout=0.25)
                except subprocess.TimeoutExpired:
                    pass
        except psutil.NoSuchProcess:
            return proc.wait()
        finally:
            if proc.poll() is None:
                stop(proc)
        return proc.returncode


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for name in DEFAULTS:
        parser.add_argument("--" + name.replace("_", "-"), type=float, default=DEFAULTS[name])
    parser.add_argument("command", nargs="*")
    options = vars(parser.parse_args())
    command = options.pop("command")
    policy = limits(options)
    if not command:
        load = probe()
        print(json.dumps({**load, "eligible": eligible(load, policy)}))
    else:
        try:
            sys.exit(run(command, policy))
        except (RuntimeError, OSError, psutil.Error) as error:
            sys.exit(str(error))
