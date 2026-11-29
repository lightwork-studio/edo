"""Verify recipe ingredient reordering in an offline Android release."""

import json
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-recipe-ingredient-reorder"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))


def rows_matching(predicate, expected, timeout=20):
    deadline = time.monotonic() + timeout
    rows = []
    while time.monotonic() < deadline:
        try:
            if "dumped to" not in adb("shell", "uiautomator", "dump", UI_PATH):
                continue
            tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
            rows = sorted(
                [node for node in tree.iter("node") if predicate(node)],
                key=lambda node: bounds(node)[1],
            )
            if len(rows) == expected:
                return rows
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ElementTree.ParseError):
            pass
        time.sleep(0.5)
    raise AssertionError(f"Found {len(rows)} rows, expected {expected}")


def expect_order(values):
    rows = rows_matching(
        lambda node: node.get("class") == "android.widget.EditText"
        and "amount (" in node.get("content-desc", ""),
        len(values),
    )
    current = [row.get("text") for row in rows]
    if current != values:
        raise AssertionError(f"Wrong ingredient order. Saw {current!r}, expected {values!r}")


def move_first_sauce_after_second():
    first, second = rows_matching(
        lambda node: any(label.startswith("Reorder Tomato sauce") for label in labels(node)), 2
    )
    left, top, right, bottom = bounds(first)
    _, target_top, _, target_bottom = bounds(second)
    x = (left + right) // 2
    target_y = (target_top + target_bottom) // 2 + (target_bottom - target_top) // 3
    adb(
        "shell", "input", "swipe", str(x), str((top + bottom) // 2),
        str(x), str(target_y), "650"
    )


def open_recipe(foods, recipes, heading, name="Recipe reorder fixture"):
    tap(foods)
    tap(recipes)
    tap(name, fragments=True)
    find(heading)


def reveal(label, fragments=False):
    width, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
    for attempt in range(12):
        try:
            return find(label, fragments=fragments, timeout=3)
        except AssertionError:
            if attempt == 11:
                raise
            x = str(width // 2)
            adb("shell", "input", "swipe", x, str(height * 4 // 5), x, str(height * 2 // 5), "350")


def fixture_order(log, marker):
    for line in reversed(log.splitlines()):
        if marker in line:
            payload = line.split(marker, 1)[1]
            return json.loads(payload[payload.index("["):payload.rindex("]") + 1])
    raise AssertionError(f"Missing persisted order marker {marker!r}")


def visible_long_handles():
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    viewport = max(
        [
            bounds(node)
            for node in tree.iter("node")
            if node.get("package") == APP and node.get("scrollable") == "true"
        ],
        key=lambda area: (area[2] - area[0]) * (area[3] - area[1]),
    )
    handles = {
        label.split(", ", 1)[0]: bounds(node)
        for node in tree.iter("node")
        for label in labels(node)
        if label.startswith("Reorder Ingredient ")
    }
    return viewport, handles


def check_stationary_handle():
    for _ in range(9):
        (left, top, right, bottom), before = visible_long_handles()
        for label, (x1, y1, x2, y2) in before.items():
            if y2 - y1 < 38:
                continue
            y = (y1 + y2) // 2
            if bottom - 84 <= y <= bottom - 18:
                x = (x1 + x2) // 2
                capture("recipe-before-stationary-hold")
                adb("shell", "input", "swipe", str(x), str(y), str(x), str(y), "1450")
                time.sleep(0.6)
                capture("recipe-after-stationary-hold")
                _, after = visible_long_handles()
                print(f"Stationary hold at y={y}, within {bottom-y}px of bottom for {label!r}.")
                assert after == before, (before, after)
                return
        x = str(left + (right - left) * 4 // 5)
        y = str(top + (bottom - top) * 3 // 5)
        adb("shell", "input", "swipe", x, y, x, str(int(y) - 53), "450")
    raise AssertionError("Could not place a fully tappable long-recipe drag handle at the lower edge")


adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
open_recipe("Foods", "Recipes", "Edit recipe")
original = ["125.5", "100", "50"]
reordered = ["100", "50", "125.5"]
expect_order(original)
find("132 kcal total")
move_first_sauce_after_second()
expect_order(reordered)
find("132 kcal total")
capture("recipe-reordered-en")
tap("Back")
tap("Recipe reorder fixture", fragments=True)
expect_order(original)

move_first_sauce_after_second()
expect_order(reordered)
tap("Save recipe")
find("Recipe reorder fixture", fragments=True)

tap("Long recipe drag fixture", fragments=True)
find("Edit recipe")
check_stationary_handle()
tap("Save recipe")
find("Long recipe drag fixture", fragments=True)
adb("shell", "am", "force-stop", APP)
adb("logcat", "-c")
start()
find("Choose a day", fragments=True)
stationary_order = fixture_order(adb("logcat", "-d", "-s", "ReactNativeJS"), "EDO_LONG_RECIPE_ORDER_FIXTURE")
initial_long = [f"fixture-long-{ordinal:02}" for ordinal in range(1, 15)] + ["fixture-wide"]
assert stationary_order == initial_long, (stationary_order, initial_long)
print("A stationary hold left the long recipe order unchanged after saving and reopening.")
open_recipe("Foods", "Recipes", "Edit recipe", "Long recipe drag fixture")
first = find("Reorder Ingredient 01 with a long descriptive name", fragments=True)
try:
    find("Reorder Ingredient 14", fragments=True, timeout=3)
except AssertionError:
    pass
else:
    raise AssertionError("The long drag target must start outside the viewport")
left, top, right, bottom = bounds(first)
_, height = map(int, re.findall(r"(\d+)x(\d+)", adb("shell", "wm", "size"))[-1])
x = str((left + right) // 2)
adb("shell", "input", "swipe", x, str((top + bottom) // 2), x, str(height - 72), "11000")
reveal("Save recipe")
tap("Save recipe")
find("Long recipe drag fixture", fragments=True)

adb("shell", "am", "force-stop", APP)
adb("logcat", "-c")
adb("shell", "wm", "size", "640x1680")
adb("shell", "settings", "put", "system", "font_scale", "1.5")
app_locale("de-DE")
start()
assert_offline()
find("Tag auswählen", fragments=True)
log = adb("logcat", "-d", "-s", "ReactNativeJS")
expected = [["fixture-beans", 100], ["fixture-sauce-second", 50], ["fixture-sauce-first", 125.5]]
if fixture_order(log, "EDO_RECIPE_ORDER_FIXTURE") != expected:
    raise AssertionError("The reopened SQLite order or portions do not match the saved recipe")
long_order = fixture_order(log, "EDO_LONG_RECIPE_ORDER_FIXTURE")
expected_long = {f"fixture-long-{ordinal:02}" for ordinal in range(1, 15)} | {"fixture-wide"}
if len(long_order) != len(expected_long) or set(long_order) != expected_long:
    raise AssertionError(f"The persisted long recipe lost an ingredient: {long_order!r}")
if long_order.index("fixture-long-01") <= long_order.index("fixture-long-10"):
    raise AssertionError(f"The dragged ingredient did not reach the initially offscreen rows: {long_order!r}")
open_recipe("Essen", "Rezepte", "Rezept bearbeiten")
find("Beans verschieben, 1 von 3")
capture("recipe-reordered-de-large-text")

assert_offline()
print("The deliberate drag reached an initially hidden recipe row. Stable IDs survived reopen and the duplicate ingredients kept their original portions.")
