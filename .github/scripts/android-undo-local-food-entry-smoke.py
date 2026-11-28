"""Verify historical offline Undo, repeat-barcode routing and accessible German layout."""

from datetime import date, timedelta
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-undo-local-food-entry"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def full_label(value):
    return f"{value:%A, %B} {value.day}, {value.year}"


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
adb("shell", "pm", "grant", APP, "android.permission.CAMERA")
app_locale("en-US")
start()
assert_offline()
today = date.fromisoformat(adb("shell", "date", "+%F"))
today_header = f"{today:%a, %b} {today.day}. Choose a day"
historical = today - timedelta(days=1)
historical_label = f"{historical:%a, %b} {historical.day}"
if historical.year != today.year:
    historical_label += f", {historical.year}"
historical_header = historical_label + ". Choose a day"


def select_historical_day():
    if today.weekday() != 0:
        tap(historical_label + ",", fragments=True, widget="android.widget.Button")
    else:
        tap(today_header, widget="android.widget.Button")
        if historical.month != today.month:
            tap("Previous month")
        tap(full_label(historical))
    find(historical_header)


find("Nothing logged yet")
select_historical_day()


def type_text(value):
    typed = ""
    for char in value:
        adb("shell", "input", "text", char)
        typed += char
        find(typed, widget="android.widget.EditText", timeout=12)


def add_quick_calories(value, log="Log", quick="Quick kcal", energy="Energy in kilocalories", submit="Add to diary"):
    tap(log)
    tap(quick)
    find(energy, widget="android.widget.EditText")
    type_text(value)
    adb("shell", "input", "keyevent", "4")
    tap(submit)


def assert_absent(label):
    try:
        find(label, timeout=3)
    except AssertionError:
        return
    raise AssertionError(f"Unexpected diary entry {label!r}")


def add_barcode_and_continue():
    tap("Product barcode", widget="android.widget.EditText")
    adb("shell", "input", "text", "034000470693")
    find("034000470693", widget="android.widget.EditText")
    adb("shell", "input", "keyevent", "66")
    find("Saved on this device")
    tap("Carrot juice", fragments=True)
    tap("Scan another after adding")
    tap("Add 100 ml · 41 kcal")
    find("Enter barcode digits", widget="android.widget.EditText")


add_quick_calories("180")
find(historical_header)
find("Quick kcal, 180 kcal")
find("Added to diary")
find("Undo")

add_quick_calories("250")
find(historical_header)
find("Quick kcal, 250 kcal")
capture("historical-quick-kcal-before-undo")
tap("Undo")
find("Entry removed")
find("Quick kcal, 180 kcal")
assert_absent("Quick kcal, 250 kcal")

tap("Scan barcode")
find("Close camera")
tap("Close camera")
add_barcode_and_continue()
tap("Back")
find(historical_header)
find("Carrot juice, 100 ml, 41 kcal")
capture("historical-repeated-barcode-before-undo")
tap("Undo")
find("Entry removed")
find("Quick kcal, 180 kcal")
assert_absent("Carrot juice, 100 ml, 41 kcal")

adb("shell", "am", "force-stop", APP)
start()
assert_offline()
find("Nothing logged yet")
select_historical_day()
find("Quick kcal, 180 kcal")
assert_absent("Quick kcal, 250 kcal")
assert_absent("Carrot juice, 100 ml, 41 kcal")
capture("historical-after-offline-reopen")
tap("Log")
tap("Recent")
find("No foods logged recently.")
tap("Back")

for origin in ("Progress", "Foods"):
    tap(origin)
    tap("Log")
    tap("Scan barcode")
    add_barcode_and_continue()
    tap("Back")
    find(today_header)
    find("Carrot juice, 100 ml, 41 kcal")
    capture(f"repeated-barcode-from-{origin.lower()}-before-undo")
    tap("Undo")
    find("Entry removed")
    assert_absent("Carrot juice, 100 ml, 41 kcal")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "720x1440")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
add_quick_calories("150", "Neu", "Kalorien erfassen", "Energie in Kilokalorien", "Ins Tagebuch eintragen")
find("Ins Tagebuch eingetragen")
undo = find("Rückgängig")
log_button = find("Neu")
left, top, right, bottom = map(int, re.findall(r"\d+", undo.attrib["bounds"]))
_, log_top, _, _ = map(int, re.findall(r"\d+", log_button.attrib["bounds"]))
if bottom - top < 88 or right <= left or bottom > log_top:
    raise AssertionError(f"Undo must have a full touch target above the Log button, got {undo.attrib['bounds']!r}")
capture("german-undo-large-text")
tap("Rückgängig")
find("Eintrag entfernt")
print("Verified historical Quick kcal Undo, three repeat-scan entry points, offline reopen, Recent and German at 360 dp and 150 percent text.")
