"""Verify a simulated assisted-review approval in an offline Android release."""

import json
import math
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


def tap(label, fragments=False, widget=None, resource=None, scroll=False):
    for _ in range(4 if scroll else 1):
        try:
            node = find(
                label, fragments=fragments, widget=widget, resource=resource,
                timeout=5 if scroll else 55,
            )
            left, top, right, bottom = map(int, re.findall(r"-?\d+", node.attrib["bounds"]))
            if right > left and bottom > top:
                adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))
                return
        except AssertionError:
            if not scroll:
                raise
        if scroll:
            adb("shell", "input", "swipe", "476", "1000", "476", "690", "380")
    raise AssertionError(f"Could not reach the visible control {label!r}")


def start():
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")


def app_locale(locale):
    adb("shell", "cmd", "locale", "set-app-locales", APP, "--user", "0", "--locales", locale)


def capture(name):
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-assisted-review-approval"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def assert_absent(label):
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    assert not any(label in value for node in tree.iter("node") for value in labels(node))


def stop():
    adb("shell", "am", "force-stop", APP)


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()

# Enter an unrelated meal through the unmodified Quick kcal route.
tap("Foods")
tap("Log")
tap("Quick kcal")
find("Energy in kilocalories", widget="android.widget.EditText")
adb("shell", "input", "text", "60")
find("60", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
tap("Add to diary")
find("Quick kcal, 60 kcal")

tap("Log")
find("Review meal")
find("a banana", fragments=True)
find("2 items")
find("Log 2 items · 238 kcal")
capture("english-review-before-approval")
tap("Back")
find("Quick kcal, 60 kcal")
assert_absent("Banana raw")
assert_absent("Wholemeal bread")

stop()
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("Quick kcal, 60 kcal")


def replace_amount(value):
    tap("Menge ändern für Vollkornbrot", widget="android.widget.EditText")
    adb("shell", "input", "keyevent", "123")
    adb("shell", "input", "keyevent", "67", "67", "67", "67")
    adb("shell", "input", "text", value)
    find(value, widget="android.widget.EditText")


def expect_stored_snapshot(expected_assisted, artifact=None):
    marker = "EDO_ASSISTED_DIARY_FIXTURE"
    deadline = time.monotonic() + 35
    last = None
    while time.monotonic() < deadline:
        for line in reversed(adb("logcat", "-d", "-s", "ReactNativeJS").splitlines()):
            if marker not in line:
                continue
            payload = line.split(marker, 1)[1]
            try:
                last = json.loads(payload[payload.index("["):payload.rindex("]") + 1])
            except (ValueError, json.JSONDecodeError):
                continue
            break
        if last is None or len(last) != (2 if expected_assisted else 1):
            time.sleep(1)
            continue
        baseline = [item for meal in last for item in meal["items"] if item["name"] == "Quick kcal"]
        if len(baseline) != 1 or not math.isclose(baseline[0]["kcal"], 60):
            time.sleep(1)
            continue
        if expected_assisted:
            assisted = [meal for meal in last if len(meal["items"]) == 2]
            if len(assisted) != 1:
                time.sleep(1)
                continue
            items = {item["sourceId"]: item for item in assisted[0]["items"]}
            assert set(items) == {"F503100", "B101000"}, items
            for source, amount, kcal in [("F503100", 100, 79), ("B101000", 125.5, 263.55)]:
                item = items[source]
                assert item["amount"] == amount and item["unit"] == "g", item
                assert math.isclose(item["kcal"], kcal), item
        else:
            assert len(last[0]["items"]) == 1, last
        if artifact:
            output = Path(os.environ["RUNNER_TEMP"]) / "edo-assisted-review-approval"
            output.mkdir(exist_ok=True)
            (output / (artifact + ".json")).write_text(json.dumps(last, indent=2) + "\n")
        return last
    raise AssertionError(f"No matching reopened diary snapshot: {last!r}")


def require_complete_meal(artifact=None):
    find("bisher 403 kcal", fragments=True)
    find("Quick kcal, 60 kcal")
    expect_stored_snapshot(True, artifact)


def review_edited_meal():
    tap("Neu")
    find("Mahlzeit prüfen")
    find("etwas Vollkornbrot", fragments=True)
    tap("Geschätzte Menge prüfen für Vollkornbrot, 75,5 g")
    find("Menge prüfen")
    replace_amount("0")
    capture("german-native-sheet-before-invalid-save")
    tap("Änderungen speichern")
    find("Gib eine positive Menge in Gramm ein.")
    replace_amount("125,5")
    capture("german-native-sheet-with-decimal")
    tap("Änderungen speichern")
    find("Menge ändern für Vollkornbrot, 125,5 g")
    find("2 Zutaten eintragen · 343 kcal")
    capture("german-reviewed-amount")
    tap("2 Zutaten eintragen · 343 kcal", scroll=True)
    require_complete_meal("after-approval")


expect_stored_snapshot(False, "after-cancel")
review_edited_meal()
tap("Geprüfte Mahlzeit rückgängig machen")
find("bisher 60 kcal", fragments=True)
find("Quick kcal, 60 kcal")
assert_absent("Banane roh")
assert_absent("Vollkornbrot")
expect_stored_snapshot(False, "after-undo")
capture("undo-kept-unrelated-meal")
review_edited_meal()
stop()
adb("logcat", "-c")
start()
assert_offline()
require_complete_meal("cold-reopen")
capture("reviewed-meal-reopened-offline")
print("Cancel wrote no meal. Approval saved both real BLS items. Undo preserved the unrelated 60 kcal meal.")
print("The reviewed German decimal portion and captured calories survived cold restart offline.")
