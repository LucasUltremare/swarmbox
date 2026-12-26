#!/usr/bin/env python3
"""`swarmbox remote tailscale` against a fake tailscale: who it lets in, the list written before the address is served, and what it refuses
(an address in use, one Funnel made public, a tagged machine without --allow).

Run: python3 tests/fast/test_host_tailscale.py
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "support"))
from helpers import ROOT  # noqa: E402

FAKE = """#!/bin/sh
case "$1 $2" in
    "status --json") cat "$FAKE/status.json" ;;
    "serve status") cat "$FAKE/serve.json" ;;
    *) echo "$*" >> "$FAKE/calls"; [ ! -f "$FAKE/w/.local/state/swarmbox/tailscale-access.json" ] || echo listed >> "$FAKE/calls" ;;
esac
"""
SITE = "mac.tail1.ts.net:443"


class Tailscale(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="sb-ts-")
        self.addCleanup(shutil.rmtree, self.d, True)
        os.mkdir(os.path.join(self.d, "w"))
        self.access = os.path.join(self.d, "w", ".local", "state", "swarmbox", "tailscale-access.json")
        with open(os.path.join(self.d, "tailscale"), "w") as f:
            f.write(FAKE)
        os.chmod(os.path.join(self.d, "tailscale"), 0o755)
        self.status()
        self.serve({})

    def put(self, name, data):
        with open(os.path.join(self.d, name), "w") as f:
            json.dump(data, f)

    def status(self, state="Running", **me):
        self.put("status.json", {"BackendState": state, "Self": {"DNSName": "mac.tail1.ts.net.", "UserID": 7, **me},
                                 "User": {"7": {"LoginName": "Me@example.com"}}})

    def serve(self, data):
        self.put("serve.json", data)

    def run_it(self, *a):
        env = {"PATH": os.environ["PATH"], "HOME": self.d, "XDG_CONFIG_HOME": os.path.join(self.d, "c"), "FAKE": self.d,
               "SWARMBOX_TEST_TAILSCALE_BIN": os.path.join(self.d, "tailscale"), "SWARMBOX_WORKSPACE": os.path.join(self.d, "w"),
               "SWARMBOX_WEB_PORT": "7999"}
        r = subprocess.run(["sh", os.path.join(ROOT, "container", "host", "swarmbox-host"), "remote", "tailscale", *a], env=env,
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        return r.returncode, r.stdout

    def calls(self):
        try:
            with open(os.path.join(self.d, "calls")) as f:
                return f.read().splitlines()
        except OSError:
            return []

    def test_on_lets_in_the_owner_and_the_allowed_then_off(self):
        rc, out = self.run_it("--allow", "Ana@example.com")
        self.assertEqual(rc, 0, out)
        self.assertIn("https://mac.tail1.ts.net\n", out)
        with open(self.access) as f:
            self.assertEqual(json.load(f)["allow"], ["me@example.com", "ana@example.com"])
        self.assertEqual(self.calls(), ["serve --bg --https=443 http://127.0.0.1:7999", "listed"], "the list is there before the address")
        self.serve({"Web": {SITE: {"Handlers": {"/": {"Proxy": "http://127.0.0.1:7999"}}}}})
        self.assertIn("ana@example.com", self.run_it("--status")[1])
        self.assertEqual(self.run_it("--off")[0], 0)
        self.assertEqual(self.calls()[2], "serve --https=443 off")
        self.assertFalse(os.path.exists(self.access))

    def test_what_it_refuses(self):
        def refused(word, *a):
            rc, out = self.run_it(*a)
            self.assertNotEqual(rc, 0, out)
            self.assertIn(word, out)
            self.assertEqual(self.calls(), [])
        self.serve({"Web": {SITE: {"Handlers": {"/": {"Proxy": "http://127.0.0.1:3000"}}}}})
        refused("already serves")
        self.assertEqual(self.run_it("--off")[0], 0)
        self.assertEqual(self.calls(), [], "off leaves what is not ours")
        self.serve({"AllowFunnel": {SITE: True}})
        refused("Funnel")
        self.serve({})
        self.status(Tags=["tag:server"])
        refused("--allow")
        self.status(state="Stopped")
        refused("not connected")


if __name__ == "__main__":
    unittest.main()
