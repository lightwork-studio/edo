"""Exercise the Expo photo lifecycle with a virtual Android camera and networking off."""

import os
from pathlib import Path
import re
import subprocess
import time
from xml.etree import ElementTree


APP = "studio.lightwork.edo"
CAMERA = "android.permission.CAMERA"
UI_PATH = "/sdcard/edo-photo-proof.xml"


def adb(*args):
    return subprocess.check_output(["adb", *args], timeout=18, text=True).strip()


def open_app():
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")


def find(expected, fragments=False, timeout=60):
    until = time.monotonic() + timeout
    labels = []
    target = expected.casefold()
    while time.monotonic() < until:
        try:
            if "dumped to" not in adb("shell", "uiautomator", "dump", UI_PATH):
                continue
            tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
            labels = []
            for node in tree.iter("node"):
                if node.get("package") != APP:
                    continue
                for attribute in ("text", "content-desc"):
                    label = node.get(attribute, "")
                    if label:
                        labels.append(label)
                    text = label.casefold()
                    if text == target or (fragments and target in text):
                        return node
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ElementTree.ParseError):
            pass
        time.sleep(0.4)
    raise AssertionError(f"Expected {expected!r}. Visible Edo labels: {labels}.")


def tap(expected):
    node = find(expected)
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    assert left < right and top < bottom, node.attrib
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def verify_counts(received, released):
    find(f"Received {received} · Released {released} · Camera files 0")


def capture(name):
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-photo-capture-proof"
    output.mkdir(exist_ok=True)
    with (output / f"{name}.png").open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, check=True, timeout=18)


def start_camera():
    tap("Request camera")
    find("Camera ready")


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
assert adb("shell", "settings", "get", "global", "airplane_mode_on") == "1"
assert adb("shell", "settings", "get", "global", "wifi_on") == "0"

adb("shell", "pm", "revoke", APP, CAMERA)
adb("shell", "pm", "set-permission-flags", APP, CAMERA, "user-set", "user-fixed")
open_app()
tap("Request camera")
find("Camera permission denied")
verify_counts(0, 0)
capture("virtual-photo-permission-denied")

adb("shell", "am", "force-stop", APP)
adb("shell", "pm", "clear-permission-flags", APP, CAMERA, "user-set", "user-fixed")
adb("shell", "pm", "grant", APP, CAMERA)
open_app()
find("No photo staged")
start_camera()
tap("Take photo with delayed delivery")
find("Native photo callback held")
verify_counts(1, 0)
adb("shell", "input", "keyevent", "4")
find("Photo canceled with Android Back")
tap("Deliver delayed photo")
verify_counts(1, 1)
find("Request camera")
print("Android denied camera access cleanly and released a late native image after Back.")

start_camera()
tap("Take photo")
find("Native photo", fragments=True)
find("Decoded photo visible")
verify_counts(2, 1)
capture("virtual-photo-decoded-without-cache")
tap("Simulate upload failure")
find("Simulated upload failed")
find("Decoded photo visible")
verify_counts(2, 1)
tap("Retry simulated upload")
find("Simulated review ready")
find("Decoded photo visible")
verify_counts(2, 1)
capture("virtual-photo-review-without-cache")

adb("shell", "input", "keyevent", "3")
open_app()
find("Photo canceled on background")
verify_counts(2, 2)
find("Request camera")
print("The virtual camera image rendered from its native reference. Failed and retried simulation reused it, and backgrounding released it.")

start_camera()
tap("Take photo")
find("Decoded photo visible")
verify_counts(3, 2)
tap("Cancel photo")
find("Photo canceled")
verify_counts(3, 3)
adb("shell", "am", "force-stop", APP)
open_app()
find("No photo staged")
verify_counts(0, 0)
print("No Camera cache entries were observed at any stage or after reopening.")
