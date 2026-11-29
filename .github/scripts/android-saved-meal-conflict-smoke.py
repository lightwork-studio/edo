"""Compare both saved meal templates in an offline Android release."""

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


def review_template():
    assert_offline()
    find("Choose a day", fragments=True)
    tap("View sync issues")
    find("Sync issues")
    find("Saved meal")
    find("Captured phone breakfast")
    reveal("Items 1–20 of 21")
    reveal("Pending phone change. Next items")
    tap("Pending phone change. Next items")
    reveal("Items 21–21 of 21")
    reveal("Captured oats 21")
    reveal("0 kcal", fragments=True)
    reveal("Captured account breakfast")
    reveal("45.625 g", fragments=True)
    reveal("Energy unknown", fragments=True)
    reveal("Protein 0 g", fragments=True)
    reveal("Start again")
    tap("Start again")
    find("Issue 1")
    reveal("Items 1–20 of 21")
    find("Captured oats 1")
    tap("Back")
    find("View sync issues")


adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
review_template()
adb("shell", "am", "force-stop", APP)
start()
review_template()
print("Both saved meal copies, captured zero and missing values and phone paging survived an offline app restart.")
