"""Verify Diary files stays reachable with or without a Progress history."""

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


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))


def require_layout(macro_labels, stacked):
    regions = [bounds(find(label)) for label in macro_labels]
    widths = [right - left for left, _, right, _ in regions]
    if stacked:
        assert min(widths) >= 500, f"Narrow macro group {regions}"
        assert len({left for left, _, _, _ in regions}) == 1, regions
        assert all(first[3] <= second[1] for first, second in zip(regions, regions[1:])), regions
    else:
        assert max(widths) <= 250, f"Expected three columns, got {regions}"
        assert len({top for _, top, _, _ in regions}) == 1, regions
        assert all(first[2] <= second[0] for first, second in zip(regions, regions[1:])), regions
    print(f"Verified {'stacked' if stacked else 'three-column'} macro bounds {regions}", flush=True)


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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-progress-scroll-diary-files"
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


def assert_absent(label):
    try:
        find(label, timeout=4)
    except AssertionError:
        return
    raise AssertionError(f"Unexpected pinned action {label!r}")


def assert_scroll_child(label):
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    parents = {node: parent for parent in tree.iter() for node in parent}
    matches = [node for node in tree.iter("node") if label in labels(node)]
    assert matches, f"No visible {label}"
    for node in matches:
        while node in parents:
            node = parents[node]
            if node.get("class") == "android.widget.ScrollView":
                return
    raise AssertionError(f"{label} did not belong to the scrolling content")


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Progress")
find("7-day average")
assert_absent("Diary files")
capture("progress-above-the-fold")
scroll_until("Previous 28 days")
scroll_until("Protein target reached on 1 of 4 days")
scroll_until("Diary files")
assert_scroll_child("Diary files")
capture("progress-and-archive-action")
tap("Diary files")
find("Share diary archive")
tap("Back")
find("7-day average")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
app_locale("de-DE")
start()
assert_offline()
tap("Verlauf")
find("Der Fortschritt konnte nicht geladen werden.")
find("Erneut versuchen")
scroll_until("Tagebuchdateien")
assert_scroll_child("Tagebuchdateien")
capture("recovery-route-with-progress-error")
tap("Tagebuchdateien")
find("Tagebucharchiv teilen")
tap("Zurück")
find("Der Fortschritt konnte nicht geladen werden.")
print("Verified that Diary files scrolls with the charts and stays reachable when Progress cannot load.")
