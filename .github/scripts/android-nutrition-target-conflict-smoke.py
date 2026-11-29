"""Compare both saved nutrition targets in an offline Android release."""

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


def verify_english():
    assert_offline()
    find("Choose a day", fragments=True)
    tap("View sync issues")
    find("Sync issues")
    find("Nutrition targets")
    find("Pending phone change")
    reveal("Manual target")
    reveal("Nov 4, 2026")
    reveal("2026-11-03T23:30:00.003Z")
    reveal("2150.125 kcal")
    reveal("125.03125 g")
    reveal("0 g")
    reveal("Saved account copy")
    reveal("Calculated target")
    reveal("Nov 5, 2026")
    reveal("2026-11-04T23:30:00.004Z")
    reveal("2020.5 kcal")
    reveal("272.5 g")
    tap("Back")
    find("View sync issues")


adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
verify_english()
adb("shell", "am", "force-stop", APP)
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
tap("Synchronisierungsprobleme ansehen")
find("Ernährungsziele")
reveal("Manuelles Ziel")
reveal("Gültig ab")
reveal("125,03125 g")
reveal("Berechnetes Ziel")
reveal("2020,5 kcal")
reveal("272,5 g")
print("Saved phone and account targets kept their dates, exact values and German labels after offline restart.")
