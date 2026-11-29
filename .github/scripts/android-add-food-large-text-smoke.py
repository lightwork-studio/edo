"""Verify Add Food layout at standard and large text in an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-add-food-large-text"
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
    adb("shell", "input", "keyevent", "66")


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))


recipe = "Fixture Apfel Bowl"
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
find("Add food")
tab_boxes = [bounds(find(tab)) for tab in ["All", "Recent", "My Foods", "Recipes"]]
assert len({box[1] for box in tab_boxes}) == 1, tab_boxes
search("Search by food name", "apfel")
find("Database")
find(f"{recipe}, Recipe,", fragments=True)
find("Apple raw, BLS 4.0,", fragments=True)
adb("shell", "uiautomator", "dump", UI_PATH)
tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
bls_labels = [label for node in tree.iter("node") for label in labels(node) if ", BLS 4.0," in label]
assert bls_labels and bls_labels[0].startswith("Apple raw, BLS 4.0,"), bls_labels
capture("all-at-standard-text")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
app_locale("de-DE")
start()
assert_offline()
tap("Neu")
heading = bounds(find("Lebensmittel hinzufügen"))
assert heading[2] - heading[0] > 400, heading
tap("Rezepte")
find(f"{recipe}, Rezept,", fragments=True)
capture("full-width-recipe-at-200-percent")
tap(f"{recipe}, Rezept,", fragments=True)
find(recipe)
tap("Zurück")
find(f"{recipe}, Rezept,", fragments=True)
tap("Meine Lebensmittel")
find("Fixture Apfel Yogurt, Meine Lebensmittel,", fragments=True)
capture("full-width-my-foods-at-200-percent")
print(f"320dp German 200% used a {heading[2]-heading[0]}px title region. Recipe and My Foods choices remained actionable. English standard controls stayed in one row.")
