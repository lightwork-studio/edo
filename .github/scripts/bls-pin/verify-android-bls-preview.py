"""Verify an interrupted, immutable BLS preview download in a release APK."""

import json
import os
from pathlib import Path
import time

from android_ui import APP, adb, app_locale, assert_offline, capture, find, search, start, tap


def requests():
    if not request_log.exists():
        return []
    return [json.loads(line) for line in request_log.read_text().splitlines()]


def wait_for_outcome(outcome):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if any(request["outcome"] == outcome for request in requests()):
            return
        time.sleep(1)
    raise AssertionError(f"Missing request outcome {outcome}: {requests()}")


def stop():
    adb("shell", "am", "force-stop", APP)


def find_catalog_food(query, kcal, save=False):
    tap("Log")
    search("Search by food name", query)
    adb("shell", "input", "keyevent", "66")
    tap(query + ", BLS 4.0,", fragments=True)
    add = f"Add 100 g · {kcal} kcal"
    find(add)
    if save:
        tap(add)


fixture = Path(os.environ["RUNNER_TEMP"]) / "edo-bls-pin-fixture"
request_log = fixture / "requests.jsonl"
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
assert_offline()
start()
wait_for_outcome("interrupted-and-rotated")

find_catalog_food("Banana raw", 79, save=True)
find("Banana raw, 100 g, 79 kcal")
capture("bundled-meal-after-interrupted-download")

stop()
(fixture / "allow-retry").touch()
start()
wait_for_outcome("complete-pinned-asset")
find("Banana raw, 100 g, 79 kcal")
# The HTTP finish event precedes client-side hashing, SQLite verification and the cache move.
time.sleep(5)
stop()
adb("reverse", "--remove", "tcp:39873")
start()
assert_offline()
find("Banana raw, 100 g, 79 kcal")
capture("original-meal-after-offline-reopen")
find_catalog_food("Fixture pinned banana", 81, save=True)
find("Fixture pinned banana, 100 g, 81 kcal")
find("Banana raw, 100 g, 79 kcal")
capture("pinned-meal-and-historical-meal")

observed = requests()
allowed = {"pinned-manifest", "interrupted-and-rotated", "deferred-retry", "complete-pinned-asset"}
assert {request["outcome"] for request in observed} <= allowed, observed
assert sum(request["outcome"] == "pinned-manifest" for request in observed) >= 2, observed
print("The app used bundled BLS after interruption, retried the immutable release and reopened offline.")
print("The 79 kcal captured meal and the new 81 kcal food both remained independently available.")
