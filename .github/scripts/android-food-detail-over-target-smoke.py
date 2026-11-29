"""Verify over-target previews, edits and localized values on offline Android."""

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
    tap_node(find(label, fragments=fragments, widget=widget, resource=resource))


def tap_node(node):
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    if right <= left or bottom <= top:
        raise AssertionError(f"Cannot tap empty bounds {node.attrib['bounds']}")
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def start():
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")


def app_locale(locale):
    adb("shell", "cmd", "locale", "set-app-locales", APP, "--user", "0", "--locales", locale)


def capture(name):
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-food-detail-over-target"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def open_food(query, name, log="Log"):
    tap(log)
    node = find("Search foods by name", widget="android.widget.EditText")
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
    typed = ""
    for character in query:
        adb("shell", "input", "text", character)
        typed += character
        find(typed, widget="android.widget.EditText", timeout=12)
    adb("shell", "input", "keyevent", "4")
    tap(name, fragments=True)


def reveal(label):
    for _ in range(5):
        try:
            node = find(label, fragments=True, timeout=5)
        except AssertionError:
            pass
        else:
            left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
            if right > left and bottom > top + 8:
                return node
        adb("shell", "input", "swipe", "385", "1150", "385", "620", "300")
    capture("target-not-in-visible-viewport")
    raise AssertionError(f"Could not scroll {label!r} into visible bounds")


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
open_food("edoproof", "Edoproof Pizza")
find("Your day with this")
find("294 kcal over after", fragments=True)
find("Target 230 g. 42 g over.", fragments=True)
find("Target 150 g. 22 g left.", fragments=True)
find("Target 70 g. 12 g over.", fragments=True)
capture("food-detail-over-target-en")
tap("250 g")
find("Target 70 g. 76.5 g over.", fragments=True)
capture("food-detail-saturated-fat-en")
tap("100 g")
tap("Add 100 g · 864 kcal")
tap("Edoproof Pizza, 100 g, 864 kcal")
find("Other logged food", fragments=True)
tap("50 g")
find("138 kcal left after", fragments=True)
find("Target 230 g. 2 g over.", fragments=True)
find("Target 70 g. 9.5 g left.", fragments=True)
capture("food-detail-partial-edit-en")
tap("Back")
find("Edoproof Pizza, 100 g, 864 kcal")

open_food("edoproof", "Edoproof Unknown")
unknown = find("Target 230 g.", fragments=True)
if any(word in label for label in labels(unknown) for word in (" left.", " over.")):
    raise AssertionError("Unknown carbohydrates must not claim a remaining target balance")
capture("food-detail-unknown-en")

adb("shell", "am", "force-stop", APP)
adb("shell", "settings", "put", "system", "font_scale", "1.18")
start()
assert_offline()
tap_node(reveal("Edoproof Pizza, 100 g, 864 kcal"))
reveal("Target 230 g. 42 g over.")
capture("food-detail-inset-ring-spacing-en")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "720x1440")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
tap_node(reveal("Edoproof Pizza, 100 g, 864 kcal"))
reveal("Dein Tag mit dieser Portion")
reveal("Ziel 150 g. 22 g übrig.")
reveal("Ziel 230 g. 42 g darüber.")
capture("food-detail-over-target-de-large")
print("Verified English and German overflow, partial edit, unknown values and persisted original on offline Android.")
