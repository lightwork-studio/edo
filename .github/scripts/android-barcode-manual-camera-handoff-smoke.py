"""Check the camera during a manual offline barcode lookup."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-barcode-manual-input"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def app_snapshot(name):
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-barcode-manual-input"
    output.mkdir(exist_ok=True)
    adb("shell", "uiautomator", "dump", UI_PATH)
    (output / (name + ".xml")).write_text(adb("shell", "cat", UI_PATH))
    capture(name)


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
adb("shell", "pm", "grant", APP, "android.permission.CAMERA")
app_locale("en-US")
start()
assert_offline()

tap("Log")
find("Search by food name", widget="android.widget.EditText")
tap("Scan barcode")
tap("Open camera")
find("Close camera")
find("Hold a product barcode in view.")
app_snapshot("before-manual-focus")

tap("Product barcode", widget="android.widget.EditText")
adb("shell", "input", "text", "034000470693")
find("034000470693", widget="android.widget.EditText")
find("Open camera", timeout=15)
app_snapshot("camera-closed-with-manual-code")
print("Focusing the manual field closed the camera before the typed code was submitted.")

adb("shell", "input", "keyevent", "66")
find("Saved on this device")
find("Carrot juice")
app_snapshot("manual-offline-result")
print("The same manually typed barcode resolved through the offline cache.")

# The camera can be opened again deliberately after the manual lookup.
tap("Open camera")
find("Close camera")
find("Hold a product barcode in view.")
app_snapshot("camera-reopened-on-request")
print("The camera reopened normally after an explicit request.")
