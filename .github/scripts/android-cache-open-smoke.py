"""Verify Add Food recovery after a packaged cache open failure."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-add-food-cache-open-recovery"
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


def keyboard_shown():
    return bool(re.search(r"(?:mInputShown|mIsInputViewShown)=true", adb("shell", "dumpsys", "input_method")))


def keyboard_top():
    displays = adb("shell", "dumpsys", "window", "displays")
    for line in displays.splitlines():
        if not re.search(r"(?:type|mType)=ime\b", line, re.IGNORECASE):
            continue
        if not re.search(r"(?:visible|mVisible)=true\b", line, re.IGNORECASE):
            continue
        frame = re.search(r"(?:frame|mFrame)=\[\d+,(\d+)\]", line, re.IGNORECASE)
        if frame and int(frame.group(1)) > 0:
            return int(frame.group(1)) - 8
    print("Using the conservative 730px bound from the 754px IME baseline screenshot.")
    return 730


def scroll_results(viewport, toward_start=False):
    left, top, right, bottom = viewport
    x = str((left + right) // 2)
    upper, lower = str(top + 12), str(bottom - 12)
    start, end = (upper, lower) if toward_start else (lower, upper)
    adb("shell", "input", "swipe", x, start, x, end, "400")
    if not keyboard_shown():
        raise AssertionError("Scrolling compact results dismissed the keyboard")


def visible_result(label, viewport, fragments=False):
    left, top, right, bottom = viewport
    for _ in range(5):
        try:
            row = bounds(find(label, fragments=fragments, timeout=4))
        except AssertionError:
            scroll_results(viewport)
            continue
        visible_left, visible_top = max(left, row[0]), max(top, row[1])
        visible_right, visible_bottom = min(right, row[2]), min(bottom, row[3])
        if visible_right > visible_left and visible_bottom - visible_top >= 18:
            return str((visible_left + visible_right) // 2), str((visible_top + visible_bottom) // 2)
        scroll_results(viewport)
    raise AssertionError(f"{label!r} was not reachable in the viewport above the keyboard")


warning = "Couldn’t load the packaged-food cache."
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
find(warning)
search("Search by food name", "apfelkorn")
adb("shell", "input", "keyevent", "66")
find("Apfelkorn (apple flavoured liqueur), BLS 4.0,", fragments=True)
capture("only-bls-while-cache-failed")
tap("Recent")
find("No foods found")
absence(warning)
tap("All")
find("apfelkorn", widget="android.widget.EditText")
find(warning)
tap("Try again")
find("Fixture Apfelkorn drink", fragments=True)
find("apfelkorn", widget="android.widget.EditText")
absence(warning)
capture("same-search-after-cache-retry")
tap("Fixture Apfelkorn drink", fragments=True)
find("Add 100 ml · 41 kcal")
print("The failed packaged cache left BLS and Recent usable. Retry opened native SQLite, kept the query, and selected the actual cached 41 kcal result offline.")

# Cold launch runs the injected open-failure exactly once again; retain the first test's SQLite file.
adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1280")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
app_locale("de-DE")
start()
assert_offline()
tap("Neu")
search("Lebensmittel suchen", "apfelkorn")
if not keyboard_shown():
    raise AssertionError("Expected the software keyboard to remain visible during the narrow layout check")
list_view = find("", resource="edo-add-food-results", timeout=15)
left, top, right, reported_bottom = bounds(list_view)
bottom = min(reported_bottom, keyboard_top())
viewport = (left, top, right, bottom)
if right <= left or bottom - top < 80:
    raise AssertionError(f"No scrollable result viewport above the keyboard: {viewport}")
print(f"Android reported results bottom {reported_bottom}. Using visible viewport {viewport}.")
capture("german-320dp-large-text-cache-error-keyboard")
if reported_bottom > bottom + 32:
    raise AssertionError(f"The results list still extends behind the keyboard: {viewport}, reported bottom {reported_bottom}")
scroll_results(viewport)
find("apfelkorn", widget="android.widget.EditText")
adb("shell", "input", "tap", *visible_result("Erneut versuchen", viewport))
if not keyboard_shown():
    raise AssertionError("Tapping cache Retry dismissed the keyboard")
scroll_results(viewport, toward_start=True)
capture("german-320dp-after-cache-retry")
visible_result("Fixture Apfelkorn drink", viewport, fragments=True)
find("apfelkorn", widget="android.widget.EditText")
absence("Der Produktcache konnte nicht geladen werden.")
capture("german-320dp-cache-retry-keyboard")
print(f"German at 320 dp and 200% kept a {right-left}×{bottom-top} px results viewport. Scrolling and tapping Retry retained the keyboard and query and loaded the cached food.")
