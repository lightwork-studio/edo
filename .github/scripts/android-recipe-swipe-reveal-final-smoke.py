"""Verify recipe swipe-to-reveal in an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-recipe-swipe-reveal-final"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def swipe_left(label):
    row = find(label)
    left, top, right, bottom = map(int, re.findall(r"\d+", row.attrib["bounds"]))
    y = str((top + bottom) // 2)
    x = max(left + 1, right - 12)
    adb("shell", "input", "swipe", str(x), y, str(max(3, x - 130)), y, "450")


def open_recipe(foods, recipes, edit):
    tap(foods)
    tap(recipes)
    tap("Recipe reorder fixture", fragments=True)
    find(edit)


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
open_recipe("Foods", "Recipes", "Edit recipe")
tap("Remove Beans")
find("84 kcal total")
tap("Back")
tap("Recipe reorder fixture", fragments=True)
find("132 kcal total")

swipe_left("Beans")
find("Delete Beans")
find("Beans")
find("132 kcal total")
capture("recipe-delete-revealed-en")
tap("Back")
tap("Recipe reorder fixture", fragments=True)
find("132 kcal total")

swipe_left("Beans")
tap("Delete Beans")
find("84 kcal total")
tap("Save recipe")
find("Recipe reorder fixture", fragments=True)
adb("shell", "am", "force-stop", APP)
adb("logcat", "-c")
adb("shell", "wm", "size", "640x1680")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("Tag auswählen", fragments=True)
log = adb("logcat", "-d", "-s", "ReactNativeJS")
expected = '[["fixture-sauce-first",125.5],["fixture-sauce-second",50]]'
if "EDO_RECIPE_ORDER_FIXTURE" not in log or expected not in log:
    raise AssertionError("The saved recipe must retain both untouched duplicate ingredient snapshots")
open_recipe("Essen", "Rezepte", "Rezept bearbeiten")
swipe_left("Tomato sauce")
find("Tomato sauce löschen")
find("Tomato sauce")
find("Einheit für Tomato sauce, g")
find("84 kcal gesamt")
capture("recipe-delete-revealed-de-large-text")
tap("Löschen für Tomato sauce ausblenden")
find("Tomato sauce entfernen")
find("84 kcal gesamt")
tap("Zurück")
print("Swiping kept the multi-unit ingredient visible and dismissible at large text. Confirmed deletion kept the other duplicate IDs.")
