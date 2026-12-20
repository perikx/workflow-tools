import os
import shutil
import sys
import time


def clean(value):
    return "".join(char if char.isprintable() else "?" for char in value)


def report(db, probe, width=None, height=None):
    workers = []
    for name, load, ready in probe():
        label = f"{clean(name):12}  "
        if "error" in load:
            workers.append(label + "Unavailable")
        else:
            status = "Ready" if ready else "At limit"
            workers.append(f"{label}{status:11}  {load['cpu']:3.0f}% CPU   "
                           f"{load['ram']:.1f} GiB RAM free   {load['disk']:.1f} GiB disk free")

    checks = []
    now = time.time()
    for branch, sha, host, state, start, end in db.execute(
            "SELECT branch,rev,host,state,started,ended FROM runs ORDER BY id DESC LIMIT 100"):
        duration = "" if state == "Interrupted" else f"{max(0, (end or now) - start):.1f}s"
        checks.append(f"{clean(state):11}  {duration:>6}  {clean(branch)}  {clean(sha[:8])}  {clean(host or '')}".rstrip())
    queue = [f"{clean(branch)}  {clean(sha[:8])}" for branch, sha in
             db.execute("SELECT branch,sha FROM jobs ORDER BY rowid")]

    sections = [("Workers", workers or ["No workers"]), ("Checks", checks or ["No checks yet"]),
                ("Queue", queue or ["Empty"])]
    counts = {title: len(rows) for title, rows in sections}
    lines = []
    if height:
        lines = [time.strftime("%H:%M:%S") + "    Ctrl+C to exit", ""]
        if height < 10:
            return "Enlarge the terminal or omit --watch."[:width]
        while sum(len(rows) for _, rows in sections) > height - 7:
            _, rows = max(sections, key=lambda section: len(section[1]))
            rows.pop()
    for title, rows in sections:
        if height:
            count = counts[title]
            if count > len(rows):
                title += f"  ({len(rows)} of {count})"
        lines.append(title)
        lines.extend("  " + row for row in rows)
        lines.append("")
    return "\n".join(line if not width or len(line) <= width else line[:width - 3] + "..."
                     for line in lines[:-1])


def display(db, probe, watch):
    if not watch or not sys.stdout.isatty() or os.environ.get("TERM") == "dumb":
        print(report(db, probe))
        return
    if os.name == "nt":
        import ctypes
        kernel = ctypes.windll.kernel32
        kernel.GetStdHandle.restype = ctypes.c_void_p
        handle = ctypes.c_void_p(kernel.GetStdHandle(-11))
        mode = ctypes.c_ulong()
        if not kernel.GetConsoleMode(handle, ctypes.byref(mode)) or not kernel.SetConsoleMode(handle, mode.value | 4):
            print(report(db, probe))
            return
    try:
        print("\033[?1049h", end="", flush=True)
        while True:
            size = shutil.get_terminal_size()
            frame = report(db, probe, max(4, size.columns - 1), size.lines)
            print("\033[H\033[2J" + frame, end="", flush=True)
            time.sleep(5)
    except KeyboardInterrupt:
        pass
    finally:
        print("\033[?1049l", end="", flush=True)
        if os.name == "nt":
            kernel.SetConsoleMode(handle, mode.value)
