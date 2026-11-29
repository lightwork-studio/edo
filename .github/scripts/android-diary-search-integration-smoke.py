"""Play the Progress, barcode, and Profile routes on the same offline diary."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-diary-search-integration"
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
adb("shell", "pm", "grant", APP, "android.permission.CAMERA")
app_locale("en-US")
start()
assert_offline()

tap("Progress")
find("3 logged days · 2 days over target")
scroll_until("Previous 28 days")
scroll_until("Protein target reached on 1 of 4 days")
require_layout(
    ["Protein, 80 g, target 150 g", "Carbs, 117 g, target 211.3 g", "Fat, 40.3 g, target 70 g"],
    stacked=False,
)
capture("previous-28-days-before-barcode")

tap("Today")
find("1,064 eaten", fragments=True)
tap("Log")
find("Search by food name", widget="android.widget.EditText")
tap("Scan barcode")
tap("Open camera")
find("Close camera")
tap("Product barcode", widget="android.widget.EditText")
adb("shell", "input", "text", "034000470693")
find("034000470693", widget="android.widget.EditText")
find("Open camera")
adb("shell", "input", "keyevent", "66")
find("Saved on this device")
tap("Carrot juice", fragments=True)
tap("Add 100 ml · 41 kcal")
find("1,105 eaten", fragments=True)
scroll_until("Carrot juice", fragments=True)
capture("cached-barcode-on-the-same-diary")

tap("Profile")
tap("Import from FDDB", fragments=True)
find("Choose FDDB CSV")
tap("Back")
find("Export data")
capture("profile-returned-to-the-same-diary")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("1.105 gegessen", fragments=True)
scroll_until("Carrot juice", fragments=True)
tap("Verlauf")
scroll_until("3 erfasste Tage · 2 Tage über dem Ziel")
scroll_until("Vorherige 28 Tage")
scroll_until("Eiweißziel an 1 von 4 Tagen erreicht")
require_layout(
    ["Eiweiß, 80 g, Ziel 150 g", "Kohlenhydrate, 117 g, Ziel 211,3 g", "Fett, 40,3 g, Ziel 70 g"],
    stacked=True,
)
capture("same-progress-after-reopening-in-german")
print("Verified the combined offline barcode save, Profile return, and unchanged previous-28-day macro values after reopening the same diary in German.")

scroll_until("Tagebuchdateien")
tap("Tagebuchdateien")
find("Tagebucharchiv teilen")
capture("diary-files-from-german-progress")
tap("Zurück")
tap("Heute")
tap("Neu")
find("Lebensmittel suchen", widget="android.widget.EditText")
tap("Rezepte")
find("Fixture Apfel Bowl, Rezept,", fragments=True)
capture("recipes-from-the-same-offline-diary")
tap("Fixture Apfel Bowl, Rezept,", fragments=True)
find("Fixture Apfel Bowl")
tap("Zurück")
find("Fixture Apfel Bowl, Rezept,", fragments=True)
tap("Meine Lebensmittel")
find("Fixture Apfel Yogurt, Meine Lebensmittel,", fragments=True)
capture("my-foods-from-the-same-offline-diary")
print("The scrollable Diary files route and both saved search scopes stayed accessible in German alongside the cached barcode and Progress changes.")
