"""Verify separate packaged cache query retries in Add Food and Recipe."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-composed-offline-cache-recovery"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def absence(label):
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    assert not any(label in value for node in tree.iter("node") for value in labels(node))


def search(label, query):
    tap(label, widget="android.widget.EditText")
    adb("shell", "input", "text", query.replace(" ", "%s"))
    find(query, widget="android.widget.EditText")


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))



warning = "Couldn’t search the packaged-food cache."
cannot_open = "Couldn’t load the packaged-food cache."
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
search("Search by food name", "apfelkorn")
adb("shell", "input", "keyevent", "66")
find(cannot_open)
find("Apfelkorn (apple flavoured liqueur), BLS 4.0,", fragments=True)
tap("Try again")
find(warning)
find("Apfelkorn (apple flavoured liqueur), BLS 4.0,", fragments=True)
capture("add-food-before-retry")
tap("Try again")
find("Apfelkorn (apple flavoured liqueur), BLS 4.0,", fragments=True)
find("Fixture Apfelkorn drink", fragments=True)
find("apfelkorn", widget="android.widget.EditText")
absence(warning)
capture("add-food-after-retry")
tap("Back")
tap("Foods")
tap("Recipes")
tap("Create recipe")
tap("Recipe name", widget="android.widget.EditText")
adb("shell", "input", "text", "Fixture%sRecovered%sRecipe")
adb("shell", "input", "keyevent", "4")
tap("Add ingredient", fragments=True)
search("Search ingredients", "tomato juice")
adb("shell", "input", "keyevent", "4")
find("Tomato juice with salt", fragments=True)
find(warning)
tap("Try again")
find("Tomato juice with salt", fragments=True)
find("Fixture Tomato juice", fragments=True)
absence(warning)
capture("recipe-two-sources-after-retry")
tap("Fixture Tomato juice", fragments=True, widget="android.widget.Button")
find("Fixture Tomato juice amount (ml)")
find("20 kcal", fragments=True)
tap("Save recipe")
find("Fixture Recovered Recipe", fragments=True)
print("Add Food and Recipe both kept a BLS match and recovered a separate cached Open Food Facts query offline. Recipe saved the real 20 kcal capture.")


# Reopen the same diary with a fresh failing cache. Deal with the error from the barcode route.
adb("shell", "am", "force-stop", APP)
start()
assert_offline()
tap("Log")
tap("Scan barcode")
tap("Enter barcode digits", widget="android.widget.EditText")
adb("shell", "input", "text", "034000470693")
find("034000470693", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
tap("Find product")
find(cannot_open)
find("Search foods by name")
tap("Try again")
find("Looking up barcode…")
find("Search foods by name")
find("034000470693", widget="android.widget.EditText")
find("Fixture Apfelkorn drink", fragments=True)
tap("Fixture Apfelkorn drink", fragments=True)
find("Add 100 ml · 41 kcal")
tap("Add 100 ml · 41 kcal")
find("Fixture Apfelkorn drink", fragments=True)
capture("barcode-41kcal-saved-to-diary")

adb("shell", "am", "force-stop", APP)
start()
assert_offline()
find("Fixture Apfelkorn drink", fragments=True)
tap("Foods")
tap("Recipes")
find("Fixture Recovered Recipe, 1 serving · 1 ingredient, 20, kcal per serving")
capture("recipe-20kcal-reopened-with-same-diary")
print("The composed release kept the 20 kcal recipe and the 41 kcal leading-zero barcode meal after reopening offline.")
