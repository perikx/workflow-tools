# Resource limits

Install Python 3.11 or later and run `python -m pip install psutil`. Run the following commands from tools/pool.

```sh
python resources.py
python resources.py --job-gib 3 --reserve-gib 2 --seconds 600 -- node scripts/check.mjs
```

The first command reports available RAM and free temporary disk space in GiB, CPU use in percent and whether a job fits. The second runs your command at reduced priority where supported. Replace the sample command with a program on PATH. Use an executable, not a shell alias.

Defaults reserve 2 GiB of RAM and 2 GiB of disk space. A job may use 4 GiB and run for 1800 seconds. A CPU reading above 90 percent prevents a new start. Use --max-cpu and --disk-gib to change those thresholds.

The monitor samples the process tree about four times per second. It adds resident memory, which can count shared pages twice. It stops its own job if RAM, disk or time runs out. Short spikes can pass between samples. Use foreground commands only. Detached processes can outlive a job. Use OS limits for strict isolation.
