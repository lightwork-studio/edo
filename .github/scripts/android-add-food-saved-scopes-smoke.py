"""Verify Edo Add Food search filters in an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-add-food-saved-scopes"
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


food = "Fixture Apfel Yogurt"
recipe = "Fixture Apfel Bowl"
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
english_tabs = ["All", "Recent", "My Foods", "Recipes"]
tab_boxes = [bounds(find(tab)) for tab in english_tabs]
assert len({box[1] for box in tab_boxes}) == 1, tab_boxes
assert all(left[2] <= right[0] for left, right in zip(tab_boxes, tab_boxes[1:])), tab_boxes
search("Search by food name", "apple")
find("Database")
tap("Manage library")
find("Create recipe")
tap("Back")
find("apple", widget="android.widget.EditText")
find("Database")
tap("Data sources")
find("CC BY 4.0")
tap("Hide data source")
find("apple", widget="android.widget.EditText")
tap("Clear search")
search("Search by food name", "apfel")
find(food, fragments=True)
find(recipe, fragments=True)
find("Database")
capture("all-390dp-en")
tap("My Foods")
find("apfel", widget="android.widget.EditText")
find(food, fragments=True)
absence(recipe)
absence("Database")
capture("my-foods-390dp-en")
tap("Manage library")
find("Create recipe")
tap("Back")
find("apfel", widget="android.widget.EditText")
find(food, fragments=True)
absence(recipe)
tap("Scan barcode")
find("Enter barcode digits", widget="android.widget.EditText")
tap("Back")
find("apfel", widget="android.widget.EditText")
find(food, fragments=True)
absence(recipe)
tap("Data sources")
find("CC BY 4.0")
tap("Hide data source")
tap("Recipes")
find("apfel", widget="android.widget.EditText")
find(f"{recipe}, Recipe,", fragments=True)
absence(food)
tap(recipe, fragments=True)
find("Add 1 portion · 60 kcal")
tap("Back")
find("apfel", widget="android.widget.EditText")
find(recipe, fragments=True)
absence(food)
tap(recipe, fragments=True)
tap("Add 1 portion · 60 kcal")
find(recipe, fragments=True)
find("60 kcal", fragments=True)
tap("Log")
tap("Recent")
find(recipe, fragments=True)
absence(food)
print("390dp English controls share a row. With the broad apple query, both library management and data sources are reachable without scrolling. All, My Foods, Recipes and Recent filter distinct real SQLite data. Query and scope survive detail, barcode and library back. Recipe logged 60 kcal offline.")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
app_locale("de-DE")
start()
assert_offline()
find(recipe, fragments=True)
tap("Neu")
german_tabs = ["Alle", "Zuletzt", "Meine Lebensmittel", "Rezepte"]
german_boxes = [bounds(find(tab)) for tab in german_tabs]
assert len({box[1] for box in german_boxes}) > 1, german_boxes
assert all(0 <= box[0] < box[2] <= 640 and box[1] < box[3] for box in german_boxes), german_boxes
tap("Rezepte")
find(f"{recipe}, Rezept,", fragments=True)
absence(food)
capture("recipes-320dp-de-200")
tap("Meine Lebensmittel")
find(food, fragments=True)
absence(recipe)
capture("my-foods-320dp-de-200")
tap("Datenquellen")
for attempt in range(5):
    try:
        find("CC BY 4.0", timeout=6)
        break
    except AssertionError:
        if attempt == 4:
            raise
        adb("shell", "input", "swipe", "320", "1340", "320", "920", "350")
capture("licenses-320dp-de-200")
tap("Datenquelle ausblenden")
find(food, fragments=True)
absence(recipe)
print("320dp German 200% controls wrap within the screen. Both saved filters remain tappable after offline restart. The final attribution link is reachable by scrolling, and closing Data sources restores My Foods.")
