"""Verify the Progress presentation against a populated offline diary."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-weight-entry-final"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)

def scroll():
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    vertical = [
        tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))
        for node in tree.iter("node")
        if node.get("scrollable") == "true" and node.get("class") == "android.widget.ScrollView"
    ]
    left, top, right, bottom = max(vertical, key=lambda bounds: bounds[3] - bounds[1])
    x = str(left + max(1, (right - left) // 25))
    source = str(bottom - (bottom - top) // 5)
    target = str(top + (bottom - top) // 3)
    adb("shell", "input", "swipe", x, source, x, target, "360")


def scroll_until(label, fragments=False):
    for attempt in range(4):
        try:
            return find(label, fragments=fragments, timeout=4)
        except AssertionError:
            if attempt == 3:
                raise
            scroll()


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Progress")
find("78.4 kg", fragments=True)
scroll_until("Macros · daily average")
tap("Add weight")
find("Close weight entry")
find("Date (YYYY-MM-DD)", widget="android.widget.EditText")
tap("Save weight")
find("Enter a positive weight in kilograms.")
tap("Decrease weight")
find("Save 78.3 kg")
find("7-day average after saving", fragments=True)
find("Recent weigh-ins")
find("−0.1")
capture("weight-entry-sheet-390dp")
tap("Close weight entry")
find("Macros · daily average")
tap("Add weight")
tap("Weight in kilograms", widget="android.widget.EditText")
adb("shell", "input", "text", "77.5")
find("77.5", widget="android.widget.EditText")
capture("weight-entry-keyboard")
adb("shell", "input", "keyevent", "4")
tap("Save 77.5 kg")
find("Weight saved for", fragments=True)
find("Macros · daily average")

adb("shell", "am", "force-stop", APP)
adb("logcat", "-c")
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
app_locale("de-DE")
start()
assert_offline()
tap("Verlauf")
find("77,5 kg", fragments=True)
log = adb("logcat", "-d", "-s", "ReactNativeJS")
records = re.findall(r"EDO_WEIGHT_FIXTURE (\[[^\r\n]*?\])", log)
assert records, log[-2000:]
saved = json.loads(records[-1])
assert len(saved) == 1 and saved[0]["kg"] == 77.5, saved
assert saved[0]["localDay"] == adb("shell", "date", "+%F"), saved
print("EDO_WEIGHT_VERIFIED " + json.dumps(saved))
tap("Gewicht erfassen")
tap("Gewicht erhöhen")
find("77,6 kg speichern")
scroll_until("7-Tage-Durchschnitt nach dem Speichern", fragments=True)
capture("weight-entry-sheet-320dp-de-200")
adb("shell", "input", "keyevent", "4")
find("77,5 kg", fragments=True)
tap("Gewicht erfassen")
find("Gewicht speichern")
tap("Gewichtseingabe schließen")
find("77,5 kg", fragments=True)
print("Verified the offline manual weight sheet, cancellation, keyboard and exact save CTA, relaunch, historical values and 200% German text.")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "720x1560")
adb("shell", "settings", "put", "system", "font_scale", "1.15")
app_locale("en-US")
start()
assert_offline()
tap("Progress")
tap("Add weight")
tap("Weight in kilograms", widget="android.widget.EditText")
adb("shell", "input", "text", "120.75")
find("120.75", widget="android.widget.EditText")
find("Save 120.75 kg")
capture("weight-entry-six-digits-360dp-115")
tap("Close weight entry")
find("77.5 kg", fragments=True)
print("Verified a complete 120.75 kg entry at 360dp and 115% text without persisting its cancelled draft.")
