"""Verify personal dishes and BLS show together in offline Android search."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-search-personal-results"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def top(node):
    return int(re.findall(r"\d+", node.attrib["bounds"])[1])


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "settings", "put", "system", "font_scale", "1.0")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
find("All")
tap("Search by food name", widget="android.widget.EditText")
adb("shell", "input", "text", "apple")
find("apple", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
personal = find("Your foods and recipes")
food = find("Personal apple sauce, My Foods, 50 kcal, Per 100 g")
recipe = find("Personal apple bowl, Recipe, 29 kcal, Per portion")
database = find("Database")
if not top(personal) < top(food) < top(recipe) < top(database):
    raise AssertionError("The two local results must precede the database section")
capture("personal-and-catalog")
tap("Recent")
find("No foods found")
tap("All")
find("apple", widget="android.widget.EditText")
tap("Clear search")
find("Search by food name", widget="android.widget.EditText")
adb("shell", "input", "text", "personal%sapple%sbowl")
find("personal apple bowl", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
find("Personal apple bowl, Recipe, 29 kcal, Per portion")
find("Create food")
capture("create-after-personal-results")
tap("Create food")
find("Name", widget="android.widget.EditText")
tap("Close food editor")
find("personal apple bowl", widget="android.widget.EditText")
tap("Personal apple bowl, Recipe, 29 kcal, Per portion")
tap("Add 1 portion · 29 kcal")
find("Personal apple bowl, 1 portion, 29 kcal")
capture("recipe-logged")
adb("shell", "am", "force-stop", APP)
start()
assert_offline()
find("Personal apple bowl, 1 portion, 29 kcal")
print("Verified that local matches precede BLS, Create food remains available, the query survives scope changes and editor cancellation, and a recipe portion persists offline.")
