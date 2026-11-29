"""Verify offline barcode recovery after a packaged cache open failure."""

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
                if not expected and widget and not resource:
                    return node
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-barcode-cache-open-recovery"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def absence(label):
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    assert not any(label in value for node in tree.iter("node") for value in labels(node))


def search(label, query):
    tap(label, widget="android.widget.EditText")
    adb("shell", "input", "text", query)
    find(query, widget="android.widget.EditText")


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))



warning = "Couldn’t load the packaged-food cache."
barcode = "034000470693"
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
tap("Scan barcode")
tap("Enter barcode digits", widget="android.widget.EditText")
adb("shell", "input", "text", barcode)
find(barcode, widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
tap("Find product")
find("Product lookup is unavailable.", fragments=True)
find("Search foods by name")
find(warning)
capture("offline-barcode-cache-failed")
tap("Try again")
find("Looking up barcode…")
find("Search foods by name")
find("Saved on this device")
find(barcode, widget="android.widget.EditText")
absence(warning)
capture("offline-barcode-cache-recovered")
tap("Fixture Apfelkorn drink", fragments=True)
find("Add 100 ml · 41 kcal")
tap("Add 100 ml · 41 kcal")
find("Fixture Apfelkorn drink", fragments=True)
adb("shell", "am", "force-stop", APP)
start()
assert_offline()
find("Fixture Apfelkorn drink", fragments=True)
print("Retried the exact leading-zero barcode after SQLite reopened, saved 41 kcal, and reopened the entry in airplane mode.")

tap("Log")
tap("Scan barcode")
tap("Enter barcode digits", widget="android.widget.EditText")
adb("shell", "input", "text", barcode)
adb("shell", "input", "keyevent", "4")
tap("Find product")
find(warning)
tap("Try again")
find("Looking up barcode…")
tap("Search foods by name")
find("Add food")
print("Name search stayed available during the deliberately delayed SQLite reopen.")
