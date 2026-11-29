"""Verify the Progress presentation against a populated offline diary."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-progress-28-day-macros"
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
find("7-day average")
find("78.4 kg", fragments=True)
tap("Week")
find("1,461 / 2,083 kcal", fragments=True)
find("target 2,050 kcal, 30 kcal over target", fragments=True)
find("90 kcal over target", fragments=True)
find("Today, 1,064 kcal, target 2,150 kcal", fragments=True)
find("3 logged days · 2 days over target")
capture("progress-390dp")
scroll_until("Macros · daily average")
scroll_until("Previous 28 days")
scroll_until("Protein, 80 g, target 150 g")
scroll_until("Carbs, 117 g, target 211.3 g")
scroll_until("Fat, 40.3 g, target 70 g")
scroll_until("Protein target reached on 1 of 4 days")
capture("progress-macros-390dp")
scroll_until("Targets")
tap("Targets")
scroll_until("Track fibre")
tap("Track fibre")
scroll_until("Fibre goal (g)")
tap("Save targets")
scroll_until("Previous 28 days")
scroll_until("Fibre, at least 9 g, target 30 g")
capture("progress-macros-fibre-390dp")
adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
tap("Verlauf")
tap("3 Monate")
find("78,4 kg", fragments=True)
capture("progress-320dp-de-150")
scroll_until("1.461 / 2.083 kcal", fragments=True)
scroll_until("3 erfasste Tage · 2 Tage über dem Ziel")
earlier = find("Ziel 2.050 kcal", fragments=True)
_, top, _, bottom = map(int, re.findall(r"\d+", earlier.attrib["bounds"]))
middle = str((top + bottom) // 2)
adb("shell", "input", "swipe", "530", middle, "115", middle, "300")
find("Heute, 1.064 kcal, Ziel 2.150 kcal", fragments=True)
capture("progress-days-320dp-de-150")
scroll_until("Makros · Tagesdurchschnitt")
scroll_until("Vorherige 28 Tage")
scroll_until("Eiweißziel an 1 von 4 Tagen erreicht")
scroll_until("Ballaststoffe, mindestens 9 g, Ziel 30 g")
capture("progress-macros-320dp-de-150")
print("Verified the 28-day fibre lower bound and its saved device goal in English and German.")
print("Verified a real 28-day macro window and a separate seven-day calorie period on the same offline Android diary in English and German.")
