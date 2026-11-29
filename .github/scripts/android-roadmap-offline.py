"""Exercise a saved portion and packaged-food cache offline in a release APK."""

import json
from pathlib import Path
import re
import subprocess
import sys
import time
from xml.etree import ElementTree

APP = "studio.lightwork.edo"
UI_PATH = "/sdcard/edo-roadmap-window.xml"
EDIT_TEXT = "android.widget.EditText"


def adb(*args):
    return subprocess.check_output(["adb", *args], timeout=18, text=True).strip()


def labels(node):
    return tuple(node.get(key) or "" for key in ("text", "content-desc"))


def wait_for(description, matches, timeout=35):
    deadline = time.monotonic() + timeout
    visible = []
    while time.monotonic() < deadline:
        try:
            if "dumped to" not in adb("shell", "uiautomator", "dump", UI_PATH):
                continue
            nodes = list(ElementTree.fromstring(adb("shell", "cat", UI_PATH)).iter("node"))
            visible = sorted({value for node in nodes for value in labels(node) if value})
            for node in nodes:
                if matches(node):
                    return node
        except (subprocess.SubprocessError, ElementTree.ParseError):
            pass
        time.sleep(0.35)
    raise AssertionError(f"Expected {description}. Last visible labels: {visible}")


def find(label, *, contains=False, widget=None):
    def matches(node):
        if widget and node.get("class") != widget:
            return False
        if contains:
            return any(label.casefold() in value.casefold() for value in labels(node))
        return label in labels(node)

    return wait_for(repr(label), matches)


def tap_node(node):
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    if right <= left or bottom <= top:
        raise AssertionError(f"Cannot tap empty bounds {node.attrib['bounds']}")
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def tap(label, **options):
    tap_node(find(label, **options))


def radio_state():
    airplane = adb("shell", "settings", "get", "global", "airplane_mode_on")
    wifi = adb("shell", "cmd", "wifi", "status").splitlines()[0]
    return airplane, wifi


def assert_offline():
    airplane, wifi = radio_state()
    if airplane != "1" or wifi != "Wifi is disabled":
        raise AssertionError(f"Expected offline radios. Airplane mode: {airplane!r}. {wifi}.")


def establish_offline_state():
    adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
    adb("shell", "svc", "data", "disable")
    deadline = time.monotonic() + 25
    stable = 0
    while time.monotonic() < deadline:
        if radio_state() == ("1", "Wifi is disabled"):
            stable += 1
            if stable == 3:
                return
        else:
            stable = 0
            adb("shell", "cmd", "wifi", "set-wifi-enabled", "disabled")
        time.sleep(1)
    raise AssertionError(f"Android radios did not settle offline. Last state: {radio_state()!r}")


def open_diary():
    assert_offline()
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")
    find("Choose a day", contains=True)


def camera_denial(node):
    return node.get("resource-id", "").endswith("permission_deny_button") or any(
        label in labels(node) for label in ("Don’t allow", "Don't allow")
    )


def barcode_input(node):
    return node.get("class") == EDIT_TEXT and any(
        label in labels(node) for label in ("Product barcode", "Enter barcode digits")
    )


def enter_barcode(code):
    tap("Scan barcode")

    node = wait_for(
        "manual barcode input or the camera permission prompt",
        lambda node: camera_denial(node) or barcode_input(node),
    )
    if camera_denial(node):
        tap_node(node)
        node = wait_for("manual barcode input", barcode_input)
    tap_node(node)
    adb("shell", "input", "text", code)
    find(code, widget=EDIT_TEXT)
    adb("shell", "input", "keyevent", "66")


def check_saved(product):
    find(f'{product["name"]}, {product["amount"]}, {product["kcal"]} kcal', contains=True)


def check_lookup(product):
    enter_barcode(product["barcode"])
    find("Saved on this device")
    find(product["name"], contains=True)


def check_favorite(product):
    tap("Foods")
    tap("Favorites")
    tap(product["name"], contains=True)
    find(f'Remove {product["name"]} from favorites')


def check_fallback(code):
    enter_barcode(code)
    find("Product lookup is unavailable", contains=True)
    tap("Search foods by name")
    tap("Search by food name", widget=EDIT_TEXT)
    adb("shell", "input", "text", "banan")
    find("banan", widget=EDIT_TEXT)
    adb("shell", "input", "keyevent", "4")
    find("Banana raw", contains=True)


def capture(output, name):
    with (output / f"{name}.png").open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def main():
    fixture = json.loads(Path(sys.argv[1]).read_text())
    output = Path(sys.argv[2])
    logged, favorite, unseen = (fixture[key] for key in ("logged", "favorite", "unseen"))
    adb("shell", "wm", "size", "780x1688")
    adb("shell", "wm", "density", "320")
    adb("shell", "cmd", "locale", "set-app-locales", APP, "--user", "0", "--locales", "en-US")
    establish_offline_state()
    (output / "radios-before-launch.txt").write_text(
        adb("shell", "cmd", "wifi", "status") + "\n"
    )
    open_diary()
    print("Release app launched in airplane mode with Wi-Fi off.")
    check_lookup(logged)
    tap(logged["name"], contains=True)
    tap(f'Add {logged["amount"]} · {logged["kcal"]} kcal')
    check_saved(logged)
    capture(output, "01-portion-saved-offline")
    print("Saved the 100 ml / 42 kcal cached portion offline.")

    check_lookup(favorite)
    tap(favorite["name"], contains=True)
    tap(f'Add {favorite["name"]} to favorites')
    find(f'Remove {favorite["name"]} from favorites')
    tap("Back")
    tap("Back")
    check_favorite(favorite)
    tap("Back")
    tap("Today")
    check_fallback(unseen)
    print("A leading-zero barcode, a separately starred product and an unseen barcode all worked offline.")

    adb("shell", "am", "force-stop", APP)
    assert adb("shell", f"pidof {APP} || true") == ""
    open_diary()
    check_saved(logged)
    capture(output, "02-portion-reopened-offline")
    check_lookup(logged)
    capture(output, "03-cached-leading-zero-barcode")
    tap("Back")
    check_favorite(favorite)
    capture(output, "04-favorite-reopened-offline")
    tap("Back")
    tap("Today")
    check_fallback(unseen)
    capture(output, "05-unseen-barcode-bundled-search")
    assert_offline()
    print("After force-stop the saved 100 ml / 42 kcal portion, cached barcode, favorite "
          "and unseen-barcode fallback all worked with the radios still off.")


if __name__ == "__main__":
    main()
