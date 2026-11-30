"""Verify Add Food recovery after a packaged cache open failure."""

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


def find(expected, fragments=False, widget=None, resource=None, timeout=55, selected=None):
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
                if selected is not None and node.get("selected") != str(selected).lower():
                    continue
                if widget and node.get('class') != widget:
                    continue
                if not expected and widget and not resource:
                    return node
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
    output = Path(os.environ["RUNNER_TEMP"]) / "edo-add-food-keyboard-reflow"
    output.mkdir(exist_ok=True)
    with (output / (name + ".png")).open("wb") as file:
        subprocess.run(["adb", "exec-out", "screencap", "-p"], stdout=file, timeout=18, check=True)


def absence(label):
    adb("shell", "uiautomator", "dump", UI_PATH)
    tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
    assert not any(label in value for node in tree.iter("node") for value in labels(node))


def search(label, query):
    tap(label, widget="android.widget.EditText")
    adb("shell", "input", "text", query)
    find(query, widget="android.widget.EditText")


def bounds(node):
    return tuple(map(int, re.findall(r"\d+", node.attrib["bounds"])))


warning = "Couldn’t load the packaged-food cache."
adb("shell", "wm", "size", "780x1688")
adb("shell", "wm", "density", "320")
adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
adb("shell", "svc", "wifi", "disable")
app_locale("en-US")
start()
assert_offline()
tap("Log")
find(warning)
search("Search by food name", "apfelkorn")
adb("shell", "input", "keyevent", "66")
find("Apfelkorn (apple flavoured liqueur), BLS 4.0,", fragments=True)
capture("only-bls-while-cache-failed")
tap("Recent")
find("No foods found")
absence(warning)
tap("All")
find("apfelkorn", widget="android.widget.EditText")
find(warning)
tap("Try again")
find("Fixture Apfelkorn drink", fragments=True)
find("apfelkorn", widget="android.widget.EditText")
absence(warning)
capture("same-search-after-cache-retry")
tap("Fixture Apfelkorn drink", fragments=True)
find("Add 100 ml · 41 kcal")
print("The failed packaged cache left BLS and Recent usable. Retry opened native SQLite, kept the query, and selected the actual cached 41 kcal result offline.")

# Cold launch runs the injected open-failure exactly once again; retain the first test's SQLite file.
adb("shell", "am", "force-stop", APP)
adb("shell", "wm", "size", "640x1280")
adb("shell", "settings", "put", "system", "font_scale", "2.0")
app_locale("de-DE")
start()
assert_offline()
tap("Neu")
search("Lebensmittel suchen", "apfelkorn")

def ime_visible():
    return bool(re.search(r"(?:mInputShown|mIsInputViewShown)=true", adb("shell", "dumpsys", "input_method")))


def keyboard_top():
    displays = adb("shell", "dumpsys", "window", "displays")
    for line in displays.splitlines():
        if not re.search(r"(?:type|mType)=ime\b", line, re.IGNORECASE):
            continue
        if not re.search(r"(?:visible|mVisible)=true\b", line, re.IGNORECASE):
            continue
        frame = re.search(r"(?:frame|mFrame)=\[\d+,(\d+)\]", line, re.IGNORECASE)
        if frame and int(frame.group(1)) > 0:
            return int(frame.group(1)) - 8
    print("Using the conservative 730px bound from the 754px IME baseline screenshot.")
    return 730


def reveal_result(label, fragments=False):
    for _ in range(6):
        try:
            return find(label, fragments=fragments, timeout=2)
        except AssertionError:
            left, top, right, bottom = bounds(find("", resource="edo-add-food-results"))
            if ime_visible():
                bottom = min(bottom, keyboard_top())
            assert bottom - top >= 48, (top, bottom)
            middle = str((left + right) // 2)
            adb("shell", "input", "swipe", middle, str(bottom - 12), middle, str(top + 12), "440")
    return find(label, fragments=fragments)


def scroll_area(starting_at, child_label=None):
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        try:
            adb("shell", "uiautomator", "dump", UI_PATH)
            tree = ElementTree.fromstring(adb("shell", "cat", UI_PATH))
            for node in tree.iter("node"):
                if node.get("package") != APP or node.get("scrollable") != "true":
                    continue
                left, top, right, bottom = bounds(node)
                if top < starting_at or right - left <= 400 or bottom <= top:
                    continue
                if child_label and not any(child_label in labels(child) for child in node.iter("node")):
                    continue
                return node
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, ElementTree.ParseError):
            pass
        time.sleep(0.4)
    raise AssertionError(f"No scrollable Edo area at/after {starting_at} for {child_label!r}")


assert ime_visible(), "The Android keyboard must be visible during the compact layout check."
filters = scroll_area(350, "Alle")
filter_left, filter_top, filter_right, filter_bottom = bounds(filters)
assert filter_right - filter_left > 400 and filter_bottom <= 700, filters.attrib["bounds"]
filter_y = str((filter_top + filter_bottom) // 2)
width = filter_right - filter_left
left = str(filter_left + round(width * 0.45))
right = str(filter_left + round(width * 0.82))
for _ in range(7):
    try:
        find("Rezepte", timeout=2)
        break
    except AssertionError:
        adb("shell", "input", "swipe", right, filter_y, left, filter_y, "460")
find("Rezepte")
assert ime_visible(), "Horizontal filter gestures should keep the keyboard open."
tap("Rezepte")
find("Rezepte", selected=True)
assert ime_visible(), "Selecting a scope should keep the keyboard open."
find("apfelkorn", widget="android.widget.EditText")

# Use the visible area above Gboard, rather than the unoccluded accessibility frame.
results = find("", resource="edo-add-food-results")
result_left, result_top, result_right, result_bottom = bounds(results)
visible_bottom = min(result_bottom, keyboard_top())
assert result_top >= filter_bottom - 2, (results.attrib["bounds"], filters.attrib["bounds"])
assert visible_bottom - result_top >= 54, (results.attrib["bounds"], filters.attrib["bounds"])
capture("german-320dp-200-filter-strip-and-visible-results")
middle = str((result_left + result_right) // 2)
adb("shell", "input", "swipe", middle, str(visible_bottom - 4), middle, str(result_top + 4), "350")
# A short result list might not scroll. Refocus the unchanged query and submit
# through the native Search key, as in the English pass above.
tap("apfelkorn", widget="android.widget.EditText")
adb("shell", "input", "keyevent", "66")
capture("german-after-native-search-key")
all_tab = find("Alle")
recipe_tab = find("Rezepte", selected=True)
find("apfelkorn", widget="android.widget.EditText")
assert bounds(recipe_tab)[1] > bounds(all_tab)[1], (
    "The German tabs should wrap and keep the selected Recipes scope after native Search.",
    all_tab.attrib["bounds"],
    recipe_tab.attrib["bounds"],
)
tap("Alle")
find("Alle", selected=True)
notice = "Der Produktcache konnte nicht geladen werden."
find(notice)
capture("german-wrapped-with-cache-warning")
reveal_result("Erneut versuchen")
capture("german-wrapped-retry-reachable")
tap("Erneut versuchen")
reveal_result("Fixture Apfelkorn drink", fragments=True)
absence(notice)
capture("german-wrapped-filters-and-recovered-sqlite-result")
print(f"German 320dp/200 percent kept {visible_bottom - result_top} visible result pixels with the keyboard open. It kept the query through horizontal and vertical swipes, restored wrapped filters and recovered the cached result using the original term.")

# Confirm a real food can also be reached from the result viewport while typing.
tap("apfelkorn", widget="android.widget.EditText")
assert ime_visible(), "Expected Gboard to reopen on the existing query."
filter_bottom = bounds(scroll_area(350, "Alle"))[3]
list_left, list_top, list_right, list_bottom = bounds(find("", resource="edo-add-food-results"))
assert list_top >= filter_bottom - 2
uncovered_bottom = min(list_bottom, keyboard_top())
assert uncovered_bottom - list_top >= 54
food_label = "Apfelkorn, BLS 4.0,"
try:
    food = find(food_label, fragments=True, timeout=6)
except AssertionError:
    food = None
if food is not None:
    food_left, food_top, food_right, food_bottom = bounds(food)
    visible_top = max(food_top, list_top)
    visible_bottom = min(food_bottom, uncovered_bottom)
else:
    visible_bottom = visible_top = 0
capture("german-real-results-while-typing")
if visible_bottom - visible_top >= 44:
    adb(
        "shell", "input", "tap",
        str((food_left + food_right) // 2), str((visible_bottom + visible_top) // 2),
    )
    print("The actual BLS row was tappable in the uncovered view while Gboard was open.")
else:
    x = str((list_left + list_right) // 2)
    adb("shell", "input", "swipe", x, str(uncovered_bottom - 10), x, str(list_top + 10), "430")
    find("apfelkorn", widget="android.widget.EditText")
    target = find(food_label, fragments=True)
    x1, y1, x2, y2 = bounds(target)
    current_bottom = keyboard_top() if ime_visible() else 1280
    if y2 >= current_bottom:
        capture("german-result-after-native-drag")
    assert current_bottom - y1 >= 44, (target.attrib["bounds"], current_bottom)
    y = (y1 + min(y2, current_bottom)) // 2
    adb("shell", "input", "tap", str((x1 + x2) // 2), str(y))
    print("Dragging from the uncovered result area exposed the actual BLS row for selection.")
find("Menge (g)", widget="android.widget.EditText")
find("g eintragen", fragments=True)
capture("german-bls-portion-after-keyboard-search")
