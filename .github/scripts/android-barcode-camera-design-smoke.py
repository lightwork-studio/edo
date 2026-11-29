"""Verify the Today barcode shortcut in an offline Android release."""

import os
from pathlib import Path
import re
import struct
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-barcode-camera-design"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)

def wait_state(label, prop, expected, widget=None, seconds=24):
    deadline = time.monotonic() + seconds
    last = {}
    while time.monotonic() < deadline:
        node = find(label, widget=widget, timeout=seconds)
        last = node.attrib
        if last.get(prop) == expected:
            return node
    raise AssertionError(f"Expected {label!r} to have {prop}={expected}. Last state: {last}")


def camera_absent():
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    assert not any(
        "Point at the barcode" in label for node in tree.iter("node") for label in labels(node)
    ), "The camera screen is still active"


def vertical_center(node):
    _, top, _, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    return (top + bottom) / 2


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
adb("shell", "pm", "grant", APP, "android.permission.CAMERA")
app_locale("en-US")
start()
assert_offline()
tap("Scan barcode")
guide_y = vertical_center(find("Point at the barcode"))
manual_y = vertical_center(find("Type the number"))
assert 0.43 < guide_y / 1688 < 0.57, f"Guide was at y={guide_y}"
assert 0.64 < manual_y / 1688 < 0.82, f"Manual fallback was at y={manual_y}"
print(f"Camera guide center: {guide_y / 1688:.1%}; manual fallback: {manual_y / 1688:.1%}")
wait_state("Flashlight", "enabled", "true")
wait_state("Flashlight", "checked", "false")
tap("Flashlight")
wait_state("Flashlight", "checked", "true")
capture("scanner-immersive-en-390dp")

adb("shell", "input", "keyevent", "3")
start()
wait_state("Flashlight", "checked", "false")
tap("Type the number")
field = "android.widget.EditText"
wait_state("Product barcode", "focused", "true", widget=field)
camera_absent()
capture("scanner-manual-field-focused")
adb("shell", "input", "text", "034000470693")
find("034000470693", widget=field)
adb("shell", "input", "keyevent", "66")
find("Saved on this device")
tap("Carrot juice", fragments=True)
find("Add 100 ml · 41 kcal")
tap("Back")
find("Saved on this device")
camera_absent()
tap("Open camera")
wait_state("Flashlight", "checked", "false")
find("Point at the barcode")
tap("Back")
find("Scan barcode")

adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1450")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
tap("Barcode scannen")
find("Richte die Kamera auf den Barcode")
wait_state("Taschenlampe", "checked", "false")
capture("scanner-immersive-de-320dp-150")
tap("Nummer eingeben")
wait_state("Produktbarcode", "focused", "true", widget=field)
print("Verified the full-screen camera, torch reset, focused manual entry, offline cached barcode and German large text.")


# Use actual landscape bounds at 2× density and the largest tested font scale.
adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1280")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
adb("shell", "settings", "put", "system", "accelerometer_rotation", "0")
adb("shell", "wm", "user-rotation", "lock", "1")
start()
assert_offline()
tap("Barcode scannen")
find("Richte die Kamera auf den Barcode")
wait_state("Taschenlampe", "enabled", "true")
capture("scanner-landscape-de-320dp-200")
screenshot = Path(os.environ["RUNNER_TEMP"], "edo-barcode-camera-design", "scanner-landscape-de-320dp-200.png")
with screenshot.open("rb") as image:
    image.seek(16)
    width, height = struct.unpack(">II", image.read(8))
assert width > height and height == 640, (width, height)
guide = find("Richte die Kamera auf den Barcode")
manual = find("Nummer eingeben", timeout=8)
guide_box = tuple(map(int, re.findall(r"\d+", guide.attrib["bounds"])))
manual_box = tuple(map(int, re.findall(r"\d+", manual.attrib["bounds"])))
print(f"Compact scanner {width}×{height}px guide={guide_box} manual={manual_box}.")
assert manual_box[2] - manual_box[0] >= 88 and manual_box[3] - manual_box[1] >= 88, manual_box
assert guide_box[3] <= manual_box[1] and manual_box[3] < height, (guide_box, manual_box)
tap("Taschenlampe")
wait_state("Taschenlampe", "checked", "true")
capture("scanner-landscape-de-torch-active")
tap("Nummer eingeben")
wait_state("Produktbarcode", "focused", "true", widget=field)
capture("scanner-landscape-de-focused-manual")
print("The 320dp-high German landscape scanner kept the aiming directions and 44dp manual fallback usable.")
