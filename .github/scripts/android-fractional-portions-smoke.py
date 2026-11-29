"""Verify measured and unweighed fractional portions offline."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-fractional-portions"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def reveal(expected):
    for _ in range(5):
        try:
            node = find(expected, timeout=5)
        except AssertionError:
            pass
        else:
            left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
            if right > left and bottom > top + 8:
                return node
        adb("shell", "input", "swipe", "300", "1250", "300", "760", "300")
    capture("fractional-value-not-in-visible-viewport")
    raise AssertionError(f"Could not scroll {expected!r} into visible bounds")


def tap_revealed(expected):
    node = reveal(expected)
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Foods")
tap("Mock yogurt", fragments=True)
find("Amount (g)", widget="android.widget.EditText")
find("0.25 portions · 37.5 g")
tap("0.5 portions · 75 g")
find("75", widget="android.widget.EditText")
find("Amount (g)", widget="android.widget.EditText")
find("Add 75 g · 75 kcal")
capture("half-measured-serving-in-grams-en")
tap("Add 75 g · 75 kcal")
find("Mock yogurt, 75 g, 75 kcal")

tap("Foods")
tap("Mock dense yogurt", fragments=True)
tap("ml")
tap("0.5 portions · 60.68 ml")
find("60.68", widget="android.widget.EditText")
find("Add 60.68 ml · 63 kcal")
capture("half-serving-calculated-from-density-en")
tap("Back")

tap("Log")
tap("Search by food name", widget="android.widget.EditText")
for character in "bananennektar":
    adb("shell", "input", "text", character)
    time.sleep(0.08)
adb("shell", "input", "keyevent", "66")
tap("Banana nectar", fragments=True)
tap("150 g")
find("Add 150 g · 78 kcal")
tap("Back")
tap("Back")

tap("Foods")
tap("Recipes")
tap("Review 1 serving of Müsli mit Apfel")
tap("0.75 portions")
find("0.75", widget="android.widget.EditText")
tap("Add 0.75 portions · 11 kcal")
find("Müsli mit Apfel, 0.75 portion, 11 kcal")
capture("fractional-recipe-saved-en")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1680")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
app_locale("de-DE")
start()
assert_offline()
tap_revealed("Müsli mit Apfel, 0,75 Portion, 11 kcal")
find("0,75", widget="android.widget.EditText")
tap_revealed("0,5 Portionen")
find("0,5 Portionen · 7 kcal speichern")
capture("historical-fractional-recipe-after-source-change-de")
tap("Zurück")
reveal("Müsli mit Apfel, 0,75 Portion, 11 kcal")
print("Verified measured half portions, the BLS fallback and the captured fractional recipe after its source changed, offline in English and German.")
