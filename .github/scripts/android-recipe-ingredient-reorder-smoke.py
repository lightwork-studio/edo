"""Verify recipe ingredient reordering in an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-recipe-ingredient-reorder"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))


def rows_matching(predicate, expected, timeout=20):
    deadline = time.monotonic() + timeout
    rows = []
    while time.monotonic() < deadline:
        try:
            if "dumped to" not in adb("shell", "uiautomator", "dump", UI_PATH):
                continue
            tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
            rows = sorted(
                [node for node in tree.iter("node") if predicate(node)],
                key=lambda node: bounds(node)[1],
            )
            if len(rows) == expected:
                return rows
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ElementTree.ParseError):
            pass
        time.sleep(0.5)
    raise AssertionError(f"Found {len(rows)} rows, expected {expected}")


def expect_order(values):
    rows = rows_matching(
        lambda node: node.get("class") == "android.widget.EditText"
        and "amount (" in node.get("content-desc", ""),
        len(values),
    )
    current = [row.get("text") for row in rows]
    if current != values:
        raise AssertionError(f"Wrong ingredient order. Saw {current!r}, expected {values!r}")


def move_first_sauce_after_second():
    first, second = rows_matching(
        lambda node: any(label.startswith("Reorder Tomato sauce") for label in labels(node)), 2
    )
    left, top, right, bottom = bounds(first)
    _, target_top, _, target_bottom = bounds(second)
    x = (left + right) // 2
    target_y = (target_top + target_bottom) // 2 + (target_bottom - target_top) // 3
    adb(
        "shell", "input", "swipe", str(x), str((top + bottom) // 2),
        str(x), str(target_y), "650"
    )


def open_recipe(foods, recipes, heading):
    tap(foods)
    tap(recipes)
    tap("Recipe reorder fixture", fragments=True)
    find(heading)


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
open_recipe("Foods", "Recipes", "Edit recipe")
original = ["125.5", "100", "50"]
reordered = ["100", "50", "125.5"]
expect_order(original)
find("132 kcal total")
move_first_sauce_after_second()
expect_order(reordered)
find("132 kcal total")
capture("recipe-reordered-en")
tap("Back")
tap("Recipe reorder fixture", fragments=True)
expect_order(original)

move_first_sauce_after_second()
expect_order(reordered)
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
expected = '[["fixture-beans",100],["fixture-sauce-second",50],["fixture-sauce-first",125.5]]'
if "EDO_RECIPE_ORDER_FIXTURE" not in log or expected not in log:
    raise AssertionError("The reopened SQLite order or portions do not match the saved recipe")
open_recipe("Essen", "Rezepte", "Rezept bearbeiten")
find("Beans verschieben")
capture("recipe-reordered-de-large-text")
print("Android preserved both duplicate ingredients and exact portions on offline save and reopen.")
