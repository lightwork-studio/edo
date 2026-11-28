"""Verify the pinned Today nutrition summary on an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-today-pinned-nutrition"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)

def scroll(width, height, up=True):
    start, end = (int(height * 0.72), int(height * 0.30))
    if not up:
        start, end = end, start
    adb("shell", "input", "swipe", str(width // 2), str(start), str(width // 2), str(end), "430")


def verify_hidden(label):
    try:
        find(label, timeout=4)
    except AssertionError:
        return
    raise AssertionError(f"Unexpected compact summary {label!r}")


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))


def verify_separate_viewport(label, summary):
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    scroll_regions = [
        bounds(node) for node in tree.iter("node") if node.get("scrollable") == "true"
    ]
    assert scroll_regions, "The meal viewport is absent"
    viewport = max(scroll_regions, key=lambda region: region[3] - region[1])
    assert viewport[1] >= bounds(summary)[3], (viewport, bounds(summary))
    tap(label)
    find(label)


english = (
    "960 kcal eaten, 800 kcal target, 160 kcal over, Protein 88 g eaten, 75 g target, 13 g over, "
    "Carbs 80 g eaten, 12.5 g target, 67.5 g over, Fat 40 g eaten, 50 g target, 10 g left"
)
german = (
    "960 kcal gegessen, 800 kcal Ziel, 160 kcal darüber, "
    "Eiweiß 88 g gegessen, 75 g Ziel, 13 g darüber, "
    "Kohlenhydrate 80 g gegessen, 12,5 g Ziel, 67,5 g darüber, "
    "Fett 40 g gegessen, 50 g Ziel, 10 g übrig"
)

adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
find("160")
find("kcal over")
find("Pinned meal 1", fragments=True)
verify_hidden(english)
capture("today-expanded-en")

scroll(780, 1688)
pinned = find(english)
assert pinned.attrib.get("content-desc") == english, pinned.attrib
verify_separate_viewport(english, pinned)
capture("today-pinned-en")
scroll(780, 1688)
assert pinned.attrib["bounds"] == find(english).attrib["bounds"]

tap("Choose a day", fragments=True)
find("Previous month")
tap("Cancel")
find(english)
for _ in range(4):
    scroll(780, 1688, up=False)
find("160")
verify_hidden(english)
find("Pinned meal 1", fragments=True)

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("kcal darüber")
scroll(640, 1450)
scroll(640, 1450)
pinned_german = find(german)
verify_separate_viewport(german, pinned_german)
capture("today-pinned-de-320dp-150")
print("Verified real captured totals, stable pinned placement, date picker access, return to expanded rings, and German at large text size.")
