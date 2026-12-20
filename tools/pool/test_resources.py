import sys
import unittest
from unittest.mock import patch

import resources


class Budget(unittest.TestCase):
    def test_refuse_before_launch(self):
        for load in [dict(cpu=91, ram=8, disk=9), dict(cpu=0, ram=5, disk=9), dict(cpu=0, ram=8, disk=1)]:
            with patch.object(resources, "probe", return_value=load), patch("subprocess.Popen") as launch:
                with self.assertRaises(RuntimeError):
                    resources.run(["never"], resources.limits({}))
                launch.assert_not_called()

    def test_invalid_budget(self):
        for arg in [{"x": 1}, {"seconds": -1}, {"job_gib": float("nan")}, {"max_cpu": 101}]:
            with self.assertRaises(ValueError):
                resources.limits(arg)

    def test_exit_code_and_termination(self):
        policy = resources.limits(dict(max_cpu=100, reserve_gib=.01, disk_gib=.01, job_gib=.1))
        self.assertEqual(resources.run([sys.executable, "-c", "raise SystemExit(7)"], policy), 7)
        for settings, reason in [({"seconds": .1}, "time limit"), ({"job_gib": .001}, "memory budget")]:
            with self.assertRaisesRegex(Exception, reason):
                resources.run([sys.executable, "-c", "import time; time.sleep(8)"], policy | settings)
