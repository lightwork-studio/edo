"""Verify offline custom-food creation from Add Food in an Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-search-create-food"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def type_into(label, value):
    tap(label, widget="android.widget.EditText")
    adb("shell", "input", "text", value)


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "settings", "put", "system", "font_scale", "1.0")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
query = "edoverificationnomatch"
food = "Fixture Oat Bowl"
find("Search by food name", widget="android.widget.EditText")
type_into("Search by food name", query)
find("No foods found")
adb("shell", "input", "keyevent", "4")
find(query, widget="android.widget.EditText")
capture("english-no-results")
tap("Create food")
find("Name", widget="android.widget.EditText")
tap("Close food editor")
find(query, widget="android.widget.EditText")
find("No foods found")
tap("Create food")
type_into("Name", "Fixture%sOat%sBowl")
find(food, widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
type_into("Energy (kcal)", "83")
find("83", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
tap("Save food")
find(food)
find("Add 100 g · 83 kcal")
capture("english-food-detail")
tap("Add 100 g · 83 kcal")
find("Fixture Oat Bowl, 100 g, 83 kcal")
capture("english-saved")
adb("shell", "am", "force-stop", APP)
start()
assert_offline()
find("Fixture Oat Bowl, 100 g, 83 kcal")
tap("Foods")
find(food, fragments=True)

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
tap("Erfassen")
find("Lebensmittel erstellen")
capture("german-320dp-large-text")
tap("Lebensmittel erstellen")
find("Name", widget="android.widget.EditText")
tap("Lebensmittel-Editor schließen")
find("Lebensmittel suchen", widget="android.widget.EditText")
print("Verified no-results creation, unchanged query after cancel, a logged 83 kcal portion after restart, and the large-text German entry in airplane mode.")
