"""Install an emulator-fixture-only trust anchor in Expo's generated Android manifest."""

from pathlib import Path
from xml.etree import ElementTree

manifest = Path("apps/mobile/android/app/src/main/AndroidManifest.xml")
android = "http://schemas.android.com/apk/res/android"
ElementTree.register_namespace("android", android)
tree = ElementTree.parse(manifest)
application = tree.find("application")
assert application is not None
application.set(f"{{{android}}}networkSecurityConfig", "@xml/edo_fixture_tls")
tree.write(manifest, encoding="utf-8", xml_declaration=True)
