"""Verify the Today week strip in an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-today-week-accessibility"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def full_label(value):
    return f"{value:%A, %B} {value.day}, {value.year}"


def open_previous_week(today):
    previous_monday = today - timedelta(days=today.weekday() + 7)
    tap("Choose a day", fragments=True)
    if previous_monday.month != today.month:
        tap("Previous month")
    tap(full_label(previous_monday))
    return previous_monday


def assert_week_strip(today):
    assert_offline()
    find("today, 1,064 kcal so far", fragments=True)
    monday = open_previous_week(today)
    year = f", {monday.year}" if monday.year != today.year else ""
    find(f"{monday:%A, %B} {monday.day}{year}, 2,080 kcal, 70 kcal under target")
    find("2,151 kcal, 1 kcal over target", fragments=True)
    find("Nothing logged yet", fragments=True)
    find("0 kcal, 2,150 kcal under target", fragments=True)
    find("Calorie total unavailable", fragments=True)
    capture("previous-week-320dp-en")


adb("shell", "wm", "size", "640x1440")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
today = date.fromisoformat(adb("shell", "date", "+%F"))
assert_week_strip(today)
adb("shell", "am", "force-stop", APP)
start()
assert_week_strip(today)
adb("shell", "am", "force-stop", APP)
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("heute, bisher 1.064 kcal", fragments=True)
capture("current-week-320dp-de-150")
print("Today and historical calorie labels verified offline across restart and German large text.")
