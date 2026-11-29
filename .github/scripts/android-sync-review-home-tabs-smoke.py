"""Verify saved sync review from every Edo home tab in an offline Android release."""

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


def review_from_progress():
    assert_offline()
    find("Choose a day", fragments=True)
    tap("Progress")
    find("Add weight")
    tap("Week")
    find("A saved change needs sync review.")
    tap("View sync issues")
    find("Sync issues")
    find("Weigh-in")
    tap("Back")
    find("Add weight")
    assert find("Week").get("selected") == "true", "Progress lost its selected range"
    tap("View sync issues")
    find("Sync issues")
    adb("shell", "input", "keyevent", "4")
    find("Add weight")
    assert find("Week").get("selected") == "true", "Hardware Back lost the selected range"
    tap("Back")
    find("Choose a day", fragments=True)
    tap("View sync issues")
    find("Sync issues")
    tap("Back")
    find("Choose a day", fragments=True)


def review_from_foods():
    tap("Foods")
    tap("Recipes")
    assert find("Recipes").get("selected") == "true"
    tap("Search your foods", widget="android.widget.EditText")
    adb("shell", "input", "text", "Fixture")
    find("Fixture", widget="android.widget.EditText")
    adb("shell", "input", "keyevent", "4")
    find("A saved change needs sync review.")
    tap("View sync issues")
    find("Sync issues")
    find("Weigh-in")
    tap("Back")
    find("Fixture", widget="android.widget.EditText")
    assert find("Recipes").get("selected") == "true", "Library section changed after Back"
    tap("View sync issues")
    find("Sync issues")
    adb("shell", "input", "keyevent", "4")
    find("Fixture", widget="android.widget.EditText")
    assert find("Recipes").get("selected") == "true", "Library section changed after hardware Back"
    print("Foods kept the selected Recipes section and its query after both Back actions.")


def review_from_profile():
    tap("Profile")
    find("Data")
    find("A saved change needs sync review.")
    tap("View sync issues")
    find("Sync issues")
    find("Weigh-in")
    tap("Back")
    find("Data")
    tap("View sync issues")
    find("Sync issues")
    adb("shell", "input", "keyevent", "4")
    find("Data")
    print("Profile reopened the same saved issue and restored Profile after both Back actions.")


adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
review_from_progress()
review_from_foods()
review_from_profile()
adb("shell", "am", "force-stop", APP)
start()
review_from_progress()
review_from_foods()
review_from_profile()
adb("shell", "am", "force-stop", APP)
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
tap("Profil")
find("Daten")
tap("Synchronisierungsprobleme ansehen")
find("Synchronisierungsprobleme")
find("Gewichtseintrag")
print("All four home tabs opened saved issues after an offline restart. German Profile opened the same issue at 150% text.")
