"""Verify shared saved portions in an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-saved-food-portion-context"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def search(label, query):
    tap(label, widget="android.widget.EditText")
    adb("shell", "input", "text", query.replace(" ", "%s"))
    find(query, widget="android.widget.EditText")
    adb("shell", "input", "keyevent", "66")


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()

tap("Foods")
find("250.5 ml", fragments=True)
find("103 kcal", fragments=True)
tap("Add Cup fruit juice to favorites")
tap("Favorites")
find("Cup fruit juice", fragments=True)
find("250.5 ml", fragments=True)
find("103 kcal", fragments=True)
capture("english-favorite-saved-serving")

tap("Log")
search("Search by food name", "Cup fruit juice")
match = "Cup fruit juice, My Foods, 103 kcal, 250.5 ml"
find(match)
capture("english-search-saved-serving")
tap(match)
find("Add 100 ml · 41 kcal")
tap("Add 100 ml · 41 kcal")
find("Cup fruit juice, 100 ml, 41 kcal")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("Cup fruit juice, 100 ml, 41 kcal")
tap("Essen")
tap("Favoriten")
find("Cup fruit juice", fragments=True)
find("250,5 ml", fragments=True)
find("103 kcal", fragments=True)
capture("german-favorite-saved-serving")

tap("Neu")
search("Lebensmittel suchen", "Cup fruit juice")
find("Cup fruit juice, Meine Lebensmittel, 103 kcal, 250,5 ml")
capture("german-search-saved-serving")
print("My Foods, Favorites and Add Food agree on 103 kcal for the saved 250.5 ml serving.")
print("The selected 100 ml diary capture remains 41 kcal after reopening in airplane mode.")
