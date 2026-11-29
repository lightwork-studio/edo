"""Open local food search after a synthetic barcode rate limit in an offline Android release."""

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


def reveal(label, fragments=False):
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
    for attempt in range(5):
        try:
            return find(label, fragments=fragments, timeout=3)
        except AssertionError:
            if attempt == 4:
                raise
            x = str(width // 2)
            adb("shell", "input", "swipe", x, str(height * 4 // 5), x, str(height * 2 // 5), "350")


adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
find("Choose a day", fragments=True)
tap("Log")
tap("Search by food name", widget="android.widget.EditText")
for character in "bananennektar":
    adb("shell", "input", "text", character)
    time.sleep(0.08)
adb("shell", "input", "keyevent", "66")
find("Banana nectar", fragments=True)
tap("Scan barcode")
tap("Product barcode", widget="android.widget.EditText")
adb("shell", "input", "text", "012345678905")
adb("shell", "input", "keyevent", "4")
tap("Find product")
reveal("Too many product lookups. Try again in a moment.")
reveal("Search foods by name")
tap("Search foods by name")
find("bananennektar", widget="android.widget.EditText")
tap("Banana nectar", fragments=True)
tap("Add 100 g · 52 kcal")
find("Banana nectar, 100 g, 52 kcal")
assert_offline()
print("The single rate-limited barcode request preserved local Search, its query, and an offline BLS save.")
