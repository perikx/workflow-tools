import argparse
import concurrent.futures
import contextlib
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import tempfile
import time

import resources

GUARD = Path(__file__).resolve().parents[1] / "test-guard" / "test-guard.mjs"


def git(folder, *args, env=None):
    call = subprocess.run(["git", *args], cwd=folder, capture_output=True, timeout=300,
                          env=dict(os.environ, GIT_TERMINAL_PROMPT="0", **(env or {})))
    if call.returncode:
        raise RuntimeError(call.stderr.decode(errors="replace")[-1500:] or "Git rejected the merge")
    return call.stdout.decode().strip()


def validate(config):
    for key in ["repo", "base", "steps"]:
        if not config.get(key):
            raise ValueError(f"Set {key} in the pool config")
    git(None, "check-ref-format", "--branch", config["base"])
    if not isinstance(config["repo"], str) or config["repo"].startswith("-"):
        raise ValueError("Set a repository URL or absolute path")
    if not isinstance(config["steps"], list) or not all(
        isinstance(step, list) and step and all(isinstance(s, str) and s for s in step)
        for step in config["steps"]
    ):
        raise ValueError("Give each step as an array of arguments")
    hosts = config.get("hosts", ["local"])
    if not isinstance(hosts, list) or not hosts or not all(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.@-]*", h) for h in hosts):
        raise ValueError("Use local or SSH host aliases")
    resources.limits(config.get("limits", {}))


def tips(config, branch):
    git(None, "check-ref-format", "--branch", branch)
    if branch.startswith("-") or branch.startswith("@{"):
        raise ValueError("Use a literal branch name")
    if branch == config["base"]:
        raise ValueError("Choose a branch other than the base")
    refs = ["refs/heads/" + name for name in (config["base"], branch)]
    lines = git(None, "ls-remote", "--refs", "--", config["repo"], *refs).splitlines()
    found = {ref: sha for sha, ref in (line.split() for line in lines)}
    if not all(ref in found for ref in refs):
        raise ValueError("Push both branches first")
    return tuple(found[ref] for ref in refs)


def prepare(folder, job):
    base, head = job["tips"]
    git(folder, "init", "-q")
    git(folder, "fetch", "-q", "--no-tags", "--", job["repo"],
        "refs/heads/" + job["base"], "refs/heads/" + job["branch"])
    if git(folder, "merge-base", base, head) == head:
        return None
    tree = git(folder, "merge-tree", "--write-tree", base, head)
    stamp = "@" + str(job["time"]) + " +0000"
    env = {"GIT_" + role + "_" + key: value for role in ("AUTHOR", "COMMITTER")
           for key, value in [("NAME", job["name"]), ("EMAIL", job["email"]), ("DATE", stamp)]}
    return git(folder, "commit-tree", tree, "-p", base, "-p", head, "-m",
               "Merge " + job["branch"] + " into " + job["base"], env=env)


@contextlib.contextmanager
def lock(path, timeout=0):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(path, timeout=timeout)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        yield


def worker(job):
    path = Path.home() / ".workflow-tools" / "worker.lock.db"
    if job is None:
        load = resources.probe()
        with lock(path, timeout=0.1):
            return load
    policy = resources.limits(job["limits"])
    with lock(path, timeout=0.1), tempfile.TemporaryDirectory() as folder:
        if not resources.eligible(resources.probe(), policy):
            raise RuntimeError("Worker is busy")
        candidate = prepare(folder, job)
        if not candidate or candidate != job["candidate"]:
            raise RuntimeError("Worker could not reproduce the merge commit")
        git(folder, "checkout", "-q", "--detach", candidate)
        with tempfile.TemporaryFile() as log:
            for step in job["steps"]:
                code = resources.run(step, policy, cwd=folder, output=log)
                if code:
                    log.seek(max(0, log.tell() - 4096))
                    raise RuntimeError(f"Step {step[0]} exited {code}\n" + log.read().decode(errors="replace"))
        if git(folder, "rev-parse", "HEAD") != candidate or git(folder, "status", "--porcelain", "--untracked-files=no"):
            raise RuntimeError("The checks changed the tested revision")
        return {"passed": candidate}


def request(host, job=None):
    if host == "local":
        return worker(job)
    python = os.environ.get("POOL_REMOTE_PYTHON", "python3")
    script = os.environ.get("POOL_REMOTE_SCRIPT", "workspace/workflow-tools/tools/pool/pool.py")
    if not all(re.fullmatch(r"[a-zA-Z0-9_./][a-zA-Z0-9_./-]*", item) for item in (python, script)):
        raise ValueError("Use simple remote paths without spaces or shell characters")
    cmd = ["ssh", "-a", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
           "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=5", host,
           python, script, "worker"]
    timeout = 15 if job is None else 900 + len(job["steps"]) * (job["limits"]["seconds"] + 10)
    p = subprocess.run(cmd, input=json.dumps(job).encode(), capture_output=True, timeout=timeout)
    if p.returncode:
        raise RuntimeError(p.stderr.decode(errors="replace")[-4096:])
    return json.loads(p.stdout)


def rank(config):
    policy = resources.limits(config.get("limits", {}))
    def probe(host):
        try:
            load = request(host)
            return host, load, resources.eligible(load, policy)
        except (OSError, RuntimeError, subprocess.SubprocessError, sqlite3.Error, ValueError, KeyError, TypeError) as error:
            return host, {"error": str(error)}, False
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
        rows = list(executor.map(probe, config.get("hosts", ["local"])))
    return sorted(rows, key=lambda row: (row[2], row[1].get("ram", 0), -row[1].get("cpu", 100)), reverse=True)


def at_night():
    return 1 <= datetime.datetime.now().hour < 9


def check(config, branch, pinned, publish, expected=None, selected=None):
    base, head = tips(config, branch)
    if head != pinned or (expected and expected != (base, head)):
        raise RuntimeError("Branch moved. Review and queue it again")
    job = dict(repo=config["repo"], branch=branch, base=config["base"], tips=[base, head],
               time=int(time.time()), steps=config["steps"], limits=resources.limits(config.get("limits", {})),
               name=git(None, "config", "user.name"), email=git(None, "config", "user.email"))
    with tempfile.TemporaryDirectory() as folder:
        candidate = prepare(folder, job)
        if not candidate:
            print(branch, "already merged", head)
            return True
        subprocess.run(["node", str(GUARD), "--repo", folder, "--base", base, "--head", head], check=True)
        job["candidate"] = candidate
        host = next((name for name, _, ok in rank(config) if ok), None)
        if host is None:
            raise RuntimeError("No eligible worker. Check pool status")
        if selected:
            selected(host)
        print(branch, host, candidate, flush=True)
        if request(host, job).get("passed") != candidate:
            raise RuntimeError("Missing check result for this merge commit")
        if tips(config, branch) != (base, head):
            raise RuntimeError("Branch or base changed during checks. Retry")
        if publish:
            if config.get("allow_merge") is not True or not at_night():
                raise RuntimeError("Merge window closed. Retry next night")
            git(folder, "push", "--", job["repo"], candidate + ":refs/heads/" + config["base"])
        print("Merged" if publish else "Passed without push", candidate)
        return publish


def main():
    if sys.argv[1:] == ["worker"]:
        print(json.dumps(worker(json.load(sys.stdin))))
        return
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--digest")
    parser.add_argument("--local-only", action="store_true")
    commands = parser.add_subparsers(dest="action", required=True)
    for name in ("queue", "run", "remove"):
        commands.add_parser(name).add_argument("branch")
    commands.add_parser("status")
    commands.add_parser("dashboard").add_argument("--watch", action="store_true", help="Refresh every five seconds until Ctrl+C")
    commands.add_parser("ci").add_argument("branch")
    commands.add_parser("night").add_argument("--merge", action="store_true")
    args = parser.parse_args()
    content = args.config.read_bytes()
    if args.digest and hashlib.sha256(content).hexdigest() != args.digest:
        raise ValueError("Pool file changed. Review it in setup.")
    cfg = json.loads(content.decode("utf-8-sig"))
    validate(cfg)
    if args.local_only and cfg.get("hosts", ["local"]) != ["local"]:
        raise ValueError("Review remote workers in setup first.")
    key = hashlib.sha256(json.dumps([cfg["repo"], cfg["base"]]).encode()).hexdigest()
    root = Path.home() / ".workflow-tools" / "pool" / key
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(root / "queue.db", isolation_level=None)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS jobs (branch TEXT PRIMARY KEY, sha TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, branch TEXT, rev TEXT, host TEXT, state TEXT, started REAL, ended REAL)")
        if args.action == "dashboard":
            from dashboard import display
            display(db, lambda: rank(cfg), args.watch)
            return
        if args.action == "status":
            print(json.dumps({"hosts": rank(cfg), "jobs": db.execute("SELECT * FROM jobs ORDER BY rowid").fetchall()}))
            return
        def record(branch, sha, publish=False, expected=None):
            run_id = db.execute("INSERT INTO runs(branch,rev,state,started) VALUES (?,?,'Running',?)",
                                (branch, sha, time.time())).lastrowid
            def selected(host):
                db.execute("UPDATE runs SET host=? WHERE id=?", (host, run_id))
            state = "Failed"
            try:
                done = check(cfg, branch, sha, publish, expected=expected, selected=selected)
                state = "Merged" if done else "Passed"
                return done
            finally:
                db.execute("UPDATE runs SET state=?, ended=? WHERE id=?", (state, time.time(), run_id))
                db.execute("DELETE FROM runs WHERE id <= ?", (run_id - 100,))

        with lock(root / "run.db"):
            db.execute("UPDATE runs SET state='Interrupted' WHERE state='Running'")
            if args.action == "run":
                record(args.branch, tips(cfg, args.branch)[1])
                return
            if args.action == "ci":
                db.execute("CREATE TABLE IF NOT EXISTS passed (branch TEXT PRIMARY KEY, digest TEXT)")
                refs = tips(cfg, args.branch)
                digest = hashlib.sha256(json.dumps([refs, cfg], sort_keys=True).encode()).hexdigest()
                if db.execute("SELECT digest FROM passed WHERE branch=?", (args.branch,)).fetchone() == (digest,):
                    print("Already passed", *refs)
                    return
                record(args.branch, refs[1], expected=refs)
                db.execute("INSERT OR REPLACE INTO passed VALUES (?, ?)", (args.branch, digest))
                return
            if args.action == "queue":
                sha = tips(cfg, args.branch)[1]
                db.execute("INSERT OR REPLACE INTO jobs VALUES (?, ?)", (args.branch, sha))
                print("Queued", args.branch, sha)
                return
            if args.action == "remove":
                db.execute("DELETE FROM jobs WHERE branch=?", (args.branch,))
                return
            if args.merge and (cfg.get("allow_merge") is not True or not at_night()):
                raise ValueError("Enable allow_merge and start between 01:00 and 09:00 local time")
            failed = False
            for branch, sha in db.execute("SELECT * FROM jobs ORDER BY rowid").fetchall():
                try:
                    if record(branch, sha, args.merge):
                        db.execute("DELETE FROM jobs WHERE branch=? AND sha=?", (branch, sha))
                except (RuntimeError, ValueError, OSError, subprocess.SubprocessError, sqlite3.Error) as error:
                    failed = True
                    print(branch, error, file=sys.stderr)
            if failed:
                sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, ValueError, OSError, subprocess.SubprocessError, sqlite3.Error) as error:
        sys.exit(str(error))
