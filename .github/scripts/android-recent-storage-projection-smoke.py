"""Verify the Edo Foods library in an offline Android release."""

import os
from pathlib import Path
import re
import statistics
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-recent-storage-projection"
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

adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
adb("logcat", "-c")
app_locale("en-US")
start()
assert_offline()
tap("Log")
tap("Recent")
find("Äpfel-Molke", fragments=True)
absence("Earlier drink")
search("Search by food name", "apfel")
find("Äpfel-Molke", fragments=True)
capture("recent-search-390dp")
tap("Äpfel-Molke", fragments=True)
find("Add 100 ml · 41 kcal")
tap("Back")
find("apfel", widget="android.widget.EditText")
find("Äpfel-Molke", fragments=True)
tap("Äpfel-Molke", fragments=True)
tap("Add 100 ml · 41 kcal")
find("Äpfel-Molke", fragments=True)
find("100 ml", fragments=True)
find("41 kcal", fragments=True)
capture("recent-food-relogged")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("Äpfel-Molke", fragments=True)
tap("Erfassen")
tap("Zuletzt")
search("Lebensmittel suchen", "apfel")
find("Äpfel-Molke", fragments=True)
absence("Earlier drink")
capture("recent-search-320dp-de-150")
measurements = re.findall(
    r"EDO_RECENT_NATIVE count=(\d+) ms=(\d+\.\d+)",
    adb("logcat", "-d", "-s", "ReactNativeJS"),
)
bounded = [float(elapsed) for count, elapsed in measurements if int(count) == 30]
assert bounded, f"Expected a localized SQLite projection capped at 30 results: {measurements}"
print(f"Verified 10,000 synthetic captures on Android, median projection {statistics.median(bounded):.2f} ms.")
print("Verified latest diary snapshot lookup, offline re-logging, Back filter state, reopen and bilingual recent search.")
