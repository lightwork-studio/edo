"""Verify recipe ingredients at larger text sizes in an offline Android release."""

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
    left, top, right, bottom = rectangle(node)
    if right <= left or bottom <= top:
        raise AssertionError(f"Cannot tap empty bounds {node.attrib['bounds']}")
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def start():
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")


def app_locale(locale):
    adb("shell", "cmd", "locale", "set-app-locales", APP, "--user", "0", "--locales", locale)


def capture(name):
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-recipe-ingredient-large-text-final"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def rectangle(node):
    bounds = node.get("bounds", "")
    coordinates = tuple(map(int, re.findall(r"-?[0-9]+", bounds)))
    if len(coordinates) != 4:
        raise AssertionError(f"Cannot read UI bounds {bounds!r}")
    return coordinates


def visible(expected, *, widget=None):
    for _ in range(4):
        try:
            node = find(expected, widget=widget, timeout=6)
            left, top, right, bottom = rectangle(node)
            if right - left > 10 and bottom - top > 25:
                return node
        except AssertionError:
            pass
        adb("shell", "input", "swipe", "322", "1290", "322", "865", "450")
    raise AssertionError(f"{expected!r} remained outside the recipe viewport")


def open_recipe(foods, recipes, title):
    tap(foods)
    tap(recipes)
    tap("Recipe reorder fixture", fragments=True)
    find(title)


edit_text = "android.widget.EditText"
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
open_recipe("Foods", "Recipes", "Edit recipe")
name = rectangle(visible("Tomato sauce"))
amount = rectangle(visible("Tomato sauce amount (g)", widget=edit_text))
if not amount[1] <= (name[1] + name[3]) / 2 <= amount[3]:
    raise AssertionError(f"Expected horizontal layout at normal text: {name}, {amount}")
capture("recipe-ingredients-en-normal")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1680")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
open_recipe("Essen", "Rezepte", "Rezept bearbeiten")
amount_node = visible("Menge für Tomato sauce (g)", widget=edit_text)
amount = rectangle(amount_node)
name = rectangle(visible("Tomato sauce"))
if name[2] - name[0] < 240 or name[3] > amount[1] or amount[2] - amount[0] < 190:
    raise AssertionError(f"Expected a wide name above an expanded quantity: {name}, {amount}")
if amount_node.attrib.get("text") != "1234,56":
    raise AssertionError(f"Unexpected localized quantity: {amount_node.attrib}")
visible("Einheit für Tomato sauce, g")
capture("recipe-ingredients-de-large-text")
tap("Einheit für Tomato sauce, g")
visible("Portion")
tap("Portion")
new_amount = visible("Menge für Tomato sauce (Portion)", widget=edit_text)
if new_amount.attrib.get("text") != "1":
    raise AssertionError("Expected the normal default quantity when switching to portions")
tap("Rezept speichern")
find("Recipe reorder fixture", fragments=True)
adb("shell", "am", "force-stop", APP)
start()
assert_offline()
open_recipe("Essen", "Rezepte", "Rezept bearbeiten")
reopened = visible("Menge für Tomato sauce (Portion)", widget=edit_text)
if reopened.attrib.get("text") != "1":
    raise AssertionError("The edited unit and quantity did not survive reopening")
print("Verified horizontal normal text, full-width compact name, localized quantity, unit edit and offline reopen.")
