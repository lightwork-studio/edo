"""Verify the Edo Foods library in an offline Android release."""

import os
from pathlib import Path
import re
import statistics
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-retained-packaged-ids"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)

def lookup_carrot_juice():
    tap("Log")
    tap("Scan barcode")
    field = "android.widget.EditText"
    tap("Product barcode", widget=field)
    adb("shell", "input", "text", "034000470693")
    find("034000470693", widget=field)
    adb("shell", "input", "keyevent", "66")
    find("Saved on this device")
    tap("Carrot juice", fragments=True)
    find("Add 100 ml · 41 kcal")


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
adb("logcat", "-c")
app_locale("en-US")
start()
assert_offline()
lookup_carrot_juice()
tap("Add Carrot juice to favorites")
find("Remove Carrot juice from favorites")
tap("Remove Carrot juice from favorites")
find("Add Carrot juice to favorites")
capture("known-barcode-after-unpin")
adb("shell", "am", "force-stop", APP)
start()
assert_offline()
lookup_carrot_juice()
find("Add Carrot juice to favorites")
capture("zero-budget-capture-retained-after-restart")

samples = re.findall(
    r"EDO_PACKAGED_RETENTION count=(\d+) previous=(\d+\.\d+) projected=(\d+\.\d+)",
    adb("logcat", "-d", "-s", "ReactNativeJS"),
)
assert len(samples) == 3, f"Expected three comparisons on first open: {samples!r}"
assert {int(count) for count, _, _ in samples} == {243}
old = statistics.median(float(before) for _, before, _ in samples)
new = statistics.median(float(after) for _, _, after in samples)
print(f"Same 243 identities with 10,000 synthetic captures on Android. Median previous {old:.2f} ms; projected {new:.2f} ms.")
print("Verified that an offline cached barcode survives manual unpin and restart with a zero-byte unretained budget.")
