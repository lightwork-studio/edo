"""Terminate a real Android FDDB import before commit and verify recovery."""
import re
import subprocess
import sys
import time
from pathlib import Path
from xml.etree import ElementTree

APP = "studio.lightwork.edo"
UI_DUMP = "/sdcard/edo-fddb-window.xml"
CSV = "Edo-fddb-smoke.csv"
TRUNCATED = "Edo-fddb-truncated.csv"
PARKED = f"/data/user/0/{APP}/files/edo-fddb-apply-parked"


def adb(*args):
    return subprocess.check_output(["adb", *args], timeout=15, text=True)


def nodes():
    dump = adb("shell", "uiautomator", "dump", UI_DUMP)
    if "dumped to" not in dump:
        return []
    return list(ElementTree.fromstring(adb("shell", "cat", UI_DUMP)).iter("node"))


def labels(node):
    return {node.get("text"), node.get("content-desc")} - {None, ""}


def find(*expected):
    deadline = time.monotonic() + 50
    current = []
    while time.monotonic() < deadline:
        current = nodes()
        for label in expected:
            for node in current:
                if label in labels(node):
                    return label, node
        time.sleep(0.5)
    visible = sorted({label for node in current for label in labels(node)})
    raise AssertionError(f"Expected one of {expected}. Last visible labels: {visible}")


def tap_node(node):
    left, top, right, bottom = map(int, re.findall(r"\d+", node.attrib["bounds"]))
    if right <= left or bottom <= top:
        raise AssertionError(f"Cannot tap empty bounds {node.attrib['bounds']}")
    adb("shell", "input", "tap", str((left + right) // 2), str((top + bottom) // 2))


def tap(label):
    _, node = find(label)
    tap_node(node)


def assert_offline():
    assert adb("shell", "settings", "get", "global", "airplane_mode_on").strip() == "1"
    assert adb("shell", "settings", "get", "global", "wifi_on").strip() == "0"


def open_importer():
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")
    tap("Progress")
    tap("Diary files")
    tap("Import from FDDB")
    find("Choose FDDB CSV")


def choose_csv(name=CSV):
    tap("Choose FDDB CSV")
    label, node = find(name, "Show roots", "Open navigation drawer", "Downloads")
    if label != name:
        if label != "Downloads":
            tap_node(node)
            tap("Downloads")
        _, node = find(name)
    if node.get("enabled") != "true":
        raise AssertionError(f"Android reported the synthetic CSV as disabled: {node.attrib}")
    tap_node(node)
    print("Tapped the enabled CSV row in Android Downloads")


def preview_utc():
    find("Time zone of the FDDB entries")
    fields = [node for node in nodes() if node.get("class") == "android.widget.EditText"]
    assert len(fields) == 1
    field = fields[0]
    tap_node(field)
    value = field.get("text") or ""
    adb("shell", "input", "keyevent", "KEYCODE_MOVE_END", *["KEYCODE_DEL"] * len(value))
    adb("shell", "input", "text", "UTC")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    tap("Preview import")


def stop_during_apply():
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        report = adb("shell", f"cat '{PARKED}' 2>/dev/null || true").strip()
        if report == "first FDDB item written before commit":
            break
        time.sleep(0.25)
    else:
        print(adb("shell", "ls", "-l", f"/data/user/0/{APP}/files"))
        raise AssertionError("FDDB Apply never reached the first uncommitted native insert")

    command = f"pidof {APP} || true"
    process = adb("shell", command).strip()
    if not process.isdecimal():
        raise AssertionError("The app stopped before the host could terminate it")
    adb("shell", "am", "force-stop", APP)
    stop_deadline = time.monotonic() + 8
    while adb("shell", command).strip():
        if time.monotonic() >= stop_deadline:
            raise AssertionError("The interrupted app process is still running")
        time.sleep(0.25)
    print(f"Verified native process {process} stopped after its first uncommitted FDDB insert")


def add_existing_entry():
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")
    tap("Log")
    tap("Quick kcal")
    tap("Energy in kilocalories")
    adb("shell", "input", "text", "8")
    find("8")
    adb("shell", "input", "text", "0")
    find("80")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    tap("Add to diary")
    find("Quick kcal, 80 kcal")


def run(directory):
    assert_offline()
    adb("shell", "cmd", "locale", "set-app-locales", APP, "--user", "0", "--locales", "en-US")
    day = adb("shell", "date", "+%d.%m.%Y").strip()
    row = f"{day} 07:30;Soup;0000123;418,4;0;0;;"
    header = (
        "datum_tag_monat_jahr_stunde_minute;bezeichnung;interne_id;kj;"
        "kj_aktivitaeten;fett_g;kh_g;protein_g"
    )
    path = directory / CSV
    path.write_text(
        "\n".join([header, row, row, f"{day} 08:00;Walking;;;200;;;", "bad;Bread;;;;;;"]),
        encoding="utf-8-sig",
    )
    adb("shell", "mkdir", "-p", "/sdcard/Download")
    adb("push", str(path), f"/sdcard/Download/{CSV}")
    truncated = directory / TRUNCATED
    truncated.write_text(
        "\n".join([header, f"{day} 10:00;Porridge;0000456;418,4;0;0;;", f'{day} 11:00;"missing']),
        encoding="utf-8-sig",
    )
    adb("push", str(truncated), f"/sdcard/Download/{TRUNCATED}")

    add_existing_entry()
    open_importer()
    tap("Choose FDDB CSV")
    find(CSV, "Show roots", "Open navigation drawer", "Downloads")
    adb("shell", "input", "keyevent", "KEYCODE_BACK")
    find("Choose FDDB CSV")
    print("Cancel returned to the FDDB import screen")

    choose_csv()
    preview_utc()
    find("2 new · 0 already saved")
    find("1 activity rows · 1 problem rows skipped")
    find("Line 5 · Invalid date or time")
    tap("Import 2 new entries")
    stop_during_apply()

    assert_offline()
    adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity")
    find("Quick kcal, 80 kcal")
    if any("Soup" in label for node in nodes() for label in labels(node)):
        raise AssertionError("The interrupted import exposed an uncommitted meal")
    open_importer()
    choose_csv()
    preview_utc()
    find("2 new · 0 already saved")
    tap("Import 2 new entries")
    find("2 imported · 0 already saved")
    for _ in range(3):
        tap("Back")
    find("Soup")
    find("Quick kcal, 80 kcal")
    find("280")
    print("Recovered the original diary and then imported both FDDB rows once")

    adb("shell", "am", "force-stop", APP)
    assert_offline()
    open_importer()
    choose_csv()
    preview_utc()
    find("0 new · 2 already saved")
    assert all(
        not any(label.startswith("Import ") and label.endswith(" new entries") for label in labels(node))
        for node in nodes()
    )
    print("The same CSV after a full restart offered no duplicate entries")

    choose_csv(TRUNCATED)
    preview_utc()
    find("Preview stopped at line 3. Choose a complete export to import these entries.")
    find("1 new · 0 already saved")
    assert all(
        not any(label.startswith("Import ") and label.endswith(" new entries") for label in labels(node))
        for node in nodes()
    )
    print("A structurally incomplete CSV showed the failed line and offered no Apply action")


if __name__ == "__main__":
    run(Path(sys.argv[1]))
