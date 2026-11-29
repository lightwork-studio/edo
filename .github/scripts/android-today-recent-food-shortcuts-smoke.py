"""Verify recent food chips in an offline Android release."""

from datetime import date, timedelta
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-today-recent-food-shortcuts"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def assert_absent(label, widget=None):
    try:
        find(label, widget=widget, timeout=3)
    except AssertionError:
        return
    raise AssertionError(f"Unexpected visible label {label!r}")


def yesterday_label():
    today = date.fromisoformat(adb("shell", "date", "+%F"))
    previous = today - timedelta(days=1)
    if previous.month != today.month:
        tap("Previous month")
    return f"{previous:%A, %B} {previous.day}, {previous.year}"


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
find("Nothing logged yet")
assert_absent("Recent")
tap("Log")
tap("Search by food name", widget="android.widget.EditText")
for character in "bananennektar":
    adb("shell", "input", "text", character)
    time.sleep(0.08)
adb("shell", "input", "keyevent", "66")
tap("Banana nectar", fragments=True)
tap("Add 100 g · 52 kcal")
find("52 kcal so far", fragments=True)
chip_widget = "android.widget.Button"
find("Banana nectar", widget=chip_widget)
capture("today-with-recent-food-en")

tap("Banana nectar", widget=chip_widget)
find("Add 100 g · 52 kcal")
tap("Back")
find("52 kcal so far", fragments=True)
find("Banana nectar", widget=chip_widget)

tap("Choose a day", fragments=True)
tap(yesterday_label())
find("Nothing logged yet")
assert_absent("Banana nectar", widget=chip_widget)
tap("today, 52 kcal so far", fragments=True)

tap("Banana nectar", widget=chip_widget)
tap("150 g")
tap("Add 150 g · 78 kcal")
find("130 kcal so far", fragments=True)
find("Banana nectar", widget=chip_widget)
adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1680")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("bisher 130 kcal", fragments=True)
find("Banana nectar", widget=chip_widget)
capture("today-with-recent-food-de-large-text")
print("Recent food opened review with no write on Back and kept its offline save after restart.")
