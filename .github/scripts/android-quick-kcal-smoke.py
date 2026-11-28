"""Verify a historical offline quick calorie entry and German layout."""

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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-quick-kcal"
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


tap("Log")
try:
    find("All")
except AssertionError:
    capture("search-after-log")
    raise
tap("Search by food name", widget="android.widget.EditText")
type_text("zzedo")
adb("shell", "input", "keyevent", "4")
tap("Quick kcal")
find("Energy in kilocalories", widget="android.widget.EditText")
tap("Back")
find("zzedo", widget="android.widget.EditText")
find("All")
tap("Quick kcal")
find("Energy in kilocalories", widget="android.widget.EditText")
zero = find("Add to diary")
if zero.get("enabled") != "false":
    raise AssertionError("An empty calorie entry must not be addable")
type_text("250")
adb("shell", "input", "keyevent", "4")
capture("calories-before-save")
tap("Add to diary")
find(historical_header)
find("Quick kcal, 250 kcal")
capture("historical-calories")

tap("Quick kcal, 250 kcal")
find("250", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "KEYCODE_MOVE_END")
for remaining in ("25", "2", "0"):
    adb("shell", "input", "keyevent", "KEYCODE_DEL")
    find(remaining, widget="android.widget.EditText")
type_text("180")
adb("shell", "input", "keyevent", "4")
tap("Save changes")
find("Quick kcal, 180 kcal")
adb("shell", "am", "force-stop", APP)
start()
assert_offline()
find("Nothing logged yet")
select_historical_day()
find("Quick kcal, 180 kcal")
capture("edited-calories-after-restart")

tap("Scan barcode")
find("Close camera")
tap("Close camera")
tap("Product barcode", widget="android.widget.EditText")
adb("shell", "input", "text", "034000470693")
find("034000470693", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "66")
find("Saved on this device")
tap("Carrot juice", fragments=True)
choice = "Scan another after adding"
tap(choice)
if find(choice, widget="android.widget.Switch").get("checked") != "true":
    raise AssertionError("The barcode repeat switch must be checked")
tap("Add 100 ml · 41 kcal")
find("Enter barcode digits", widget="android.widget.EditText")
find("Open camera")
tap("Back")
find(historical_header)
find("Quick kcal, 180 kcal")
find("Carrot juice, 100 ml, 41 kcal")
capture("quick-kcal-and-repeated-barcode")


adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1280")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
tap("Neu")
create = find("Lebensmittel erstellen")
quick = find("Kalorien erfassen")
create_bottom = int(re.findall(r"\d+", create.attrib["bounds"])[3])
quick_top = int(re.findall(r"\d+", quick.attrib["bounds"])[1])
if quick_top < create_bottom:
    raise AssertionError("Large German action labels must have separate rows")
capture("german-offline-search-actions")
tap("Kalorien erfassen")
find("Energie in Kilokalorien", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "4")
find("Nur die Energie wird erfasst.")
capture("german-quick-kcal-large-text")
print("Verified historical calorie entry, in-place edit, offline restart and German layout at 320 dp and 150 percent text.")
