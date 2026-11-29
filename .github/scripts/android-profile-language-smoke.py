"""Verify device-local language settings in an offline Android release."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-profile-language"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def choose_language(profile, label, option):
    tap(profile)
    tap(label)
    tap(option)
    assert_offline()


def german_diary():
    tap("Heute")
    find("Tag auswählen", fragments=True)
    find("1.086")
    find("kcal übrig")


def english_diary():
    tap("Today")
    find("Choose a day", fragments=True)
    find("1,086")
    find("kcal left")


def restart():
    adb("shell", "am", "force-stop", APP)
    start()
    assert_offline()


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
find("Choose a day", fragments=True)

choose_language("Profile", "Language", "Deutsch")
german_diary()
restart()
find("Tag auswählen", fragments=True)
find("1.086")
tap("Profil")
find("Sprache")
capture("profile-de-persisted")
tap("Sprache")
checked = find("Deutsch", widget="android.widget.RadioButton")
if checked.get("checked") != "true":
    raise AssertionError("The persisted Deutsch option must be marked selected")
capture("profile-de-selection-open")
tap("English")
english_diary()

adb("shell", "am", "force-stop", APP)
app_locale("de-DE")
start()
assert_offline()
find("Choose a day", fragments=True)
find("1,086")
adb("shell", "wm", "size", "640x1680")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
choose_language("Profile", "Language", "System language")
german_diary()
restart()
find("Tag auswählen", fragments=True)
find("1.086")
tap("Profil")
find("Sprache")
capture("profile-system-de-large-text")
print("Both explicit language choices survived restart, and System follows the Android locale.")
