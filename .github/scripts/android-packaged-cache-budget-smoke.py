"""Measure a saturated Open Food Facts cache on an offline Android release."""

import json
import os
from pathlib import Path
import re
import subprocess
import time
from xml.etree import ElementTree

APP = "studio.lightwork.edo"
UI_PATH = "/sdcard/edo-offline-window.xml"


def adb(*args):
    return subprocess.check_output(["adb", *args], timeout=18, text=True).strip()


def assert_offline():
    if adb("shell", "settings", "get", "global", "airplane_mode_on") != "1":
        raise AssertionError("Android is not in airplane mode")
    if adb("shell", "settings", "get", "global", "wifi_on") != "0":
        raise AssertionError("Wi-Fi is not disabled")


def labels(node):
    return [label for name in ("text", "content-desc") if (label := node.get(name))]


def find(expected, fragments=False, widget=None, resource=None, timeout=55):
    deadline = time.monotonic() + timeout
    visible = []
    while time.monotonic() < deadline:
        try:
            if "dumped to" not in adb("shell", "uiautomator", "dump", UI_PATH):
                continue
            tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
            visible = sorted({label for node in tree.iter("node") for label in labels(node)})
            for node in tree.iter("node"):
                node_labels = labels(node)
                if widget and node.get('class') != widget:
                    continue
                if resource and node.get("resource-id", "").endswith(resource):
                    return node
                if expected in node_labels or (
                    fragments and any(expected.casefold() in label.casefold() for label in node_labels)
                ):
                    return node
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ElementTree.ParseError):
            pass
        time.sleep(0.5)
    raise AssertionError(f"Expected {expected!r}. Last visible labels: {visible}")


def tap(label, fragments=False, widget=None, resource=None):
    node = find(label, fragments=fragments, widget=widget, resource=resource)
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    if right <= left or bottom <= top:
        raise AssertionError(f"Cannot tap empty bounds {node.attrib['bounds']}")
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def start():
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")


def app_locale(locale):
    adb("shell", "cmd", "locale", "set-app-locales", APP, "--user", "0", "--locales", locale)


def capture(name):
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-packaged-cache-budget"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def barcode(digits):
    tap("Scan barcode")
    tap("Product barcode", widget="android.widget.EditText")
    adb("shell", "input", "text", digits)
    find(digits, widget="android.widget.EditText")
    adb("shell", "input", "keyevent", "66")


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
find("Fixture recent soup", fragments=True)
tap("Foods")
find("Fixture favorite oats", fragments=True, timeout=160)
capture("cache-budget-favorite")
tap("Today")
tap("Log")
barcode("034000470693")
find("Saved on this device")
find("Fixture favorite oats", fragments=True)
tap("Back")
barcode("4006381333931")
find("Product lookup is unavailable", fragments=True)
tap("Search foods by name")
find("Search by food name", widget="android.widget.EditText")

adb("shell", "am", "force-stop", APP)
start()
assert_offline()
tap("Foods")
find("Fixture favorite oats", fragments=True)
tap("Today")
tap("Log")
barcode("5901234123457")
find("Saved on this device")
find("Fixture recent soup", fragments=True)
capture("cache-budget-reopened-recent")

metrics = [
    json.loads(line.split("EDO_CACHE_BENCHMARK ", 1)[1])
    for line in adb("logcat", "-d", "-s", "ReactNativeJS").splitlines()
    if "EDO_CACHE_BENCHMARK " in line
]
assert len(metrics) == 1, f"Expected one benchmark record, received {len(metrics)}"
sample = metrics[0]
assert 0.9 * 4 * 1024 * 1024 <= sample["ordinaryBytes"] <= 4 * 1024 * 1024
assert 2 < sample["rows"] < sample["seeded"]
assert sample["allocatedBytes"] >= sample["livePageBytes"] >= sample["payloadBytes"]
assert sample["searchSamples"] == 60 and 0 <= sample["searchP50Ms"] <= sample["searchP95Ms"]
output = Path(os.environ["RUNNER_TEMP"]) / "edo-packaged-cache-budget" / "cache-benchmark.json"
output.write_text(json.dumps(sample, indent=2) + "\n")
print(json.dumps(sample, sort_keys=True))
print("Verified serialized cache budget, retention, offline fallback and measured native search after saturation.")
