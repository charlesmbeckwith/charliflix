import importlib.util
from pathlib import Path
import plistlib
import re
import tempfile
import unittest
import xml.etree.ElementTree as ET

spec = importlib.util.spec_from_file_location("generate_project", Path(__file__).with_name("generate_project.py"))
project = importlib.util.module_from_spec(spec)
spec.loader.exec_module(project)


class ProjectGenerationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="charliflix-tvos-project-")
        self.root = Path(self.temporary.name).resolve()
        self.assertEqual(self.root.parent, Path(tempfile.gettempdir()).resolve())
        self.assertTrue(self.root.name.startswith("charliflix-tvos-project-"))
        for name in ["CharliflixCore.swift", "CharliflixTVApp.swift", "UI/TVRootView.swift", "Tests/CoreTests.swift", ".build/generated.swift", "DerivedData/Derived.swift", "build/Derived.swift", "Package.swift"]:
            file = self.root / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("// synthetic project fixture\n", encoding="utf-8")

    def tearDown(self):
        self.assertEqual(self.root.parent, Path(tempfile.gettempdir()).resolve())
        self.assertTrue(self.root.name.startswith("charliflix-tvos-project-"))
        self.temporary.cleanup()

    def test_app_sources_exclude_tests_package_and_build_caches(self):
        self.assertEqual(project.app_sources(self.root), ["CharliflixCore.swift", "CharliflixTVApp.swift", "UI/TVRootView.swift"])

    def test_project_and_shared_scheme_are_deterministic_and_target_tvos(self):
        first = project.render(self.root, "0.3.25")
        self.assertEqual(first, project.render(self.root, "0.3.25"))
        body = first["Charliflix.xcodeproj/project.pbxproj"].decode()
        self.assertIn('PRODUCT_BUNDLE_IDENTIFIER = "com.charliflix.tvOS";', body)
        self.assertIn('TVOS_DEPLOYMENT_TARGET = "17.0";', body)
        self.assertIn('SUPPORTED_PLATFORMS = "appletvos appletvsimulator";', body)
        self.assertIn('TARGETED_DEVICE_FAMILY = "3";', body)
        self.assertIn('CURRENT_PROJECT_VERSION = "3025";', body)
        self.assertNotIn("DEVELOPMENT_TEAM", body)
        self.assertNotIn("Tests/CoreTests.swift", body)
        declared = re.findall(r"^\t\t([A-F0-9]{24}) =", body, re.MULTILINE)
        referenced = re.findall(r"(?<![A-F0-9])([A-F0-9]{24})(?![A-F0-9])", body)
        self.assertEqual(len(declared), len(set(declared)))
        self.assertEqual(set(declared), set(referenced), "Every project reference must resolve.")
        scheme = ET.fromstring(first["Charliflix.xcodeproj/xcshareddata/xcschemes/CharliflixTV.xcscheme"])
        references = scheme.findall(".//BuildableReference")
        self.assertTrue(references)
        self.assertTrue(all(item.attrib["BlueprintIdentifier"] == project.object_id("target") for item in references))
        self.assertTrue(all(item.attrib["BuildableName"] == "CharliflixTV.app" for item in references))

    def test_check_detects_source_changes_without_mutating_the_project(self):
        self.assertTrue(project.generate(self.root, "0.3.25"))
        self.assertTrue(project.generate(self.root, "0.3.25", check=True))
        file = self.root / "Charliflix.xcodeproj/project.pbxproj"
        before = file.read_bytes()
        (self.root / "UI/NewScreen.swift").write_text("// fixture", encoding="utf-8")
        self.assertFalse(project.generate(self.root, "0.3.25", check=True))
        self.assertEqual(file.read_bytes(), before)
        self.assertTrue(project.generate(self.root, "0.3.25"))
        self.assertIn('path = "UI/NewScreen.swift";', file.read_text(encoding="utf-8"))

    def test_version_mapping_and_invalid_versions(self):
        self.assertEqual(project.version_values("1.2.3"), ("1.2.3", 1002003))
        for version in ["0.3.25-beta", "01.2.3", "1.2", "1.2.1000", "../1.2.3"]:
            with self.assertRaises(ValueError):
                project.version_values(version)

    def test_source_and_generated_directory_symlinks_cannot_escape(self):
        outside = self.root / "outside"
        outside.mkdir()
        destination = outside / "outside.swift"
        destination.write_text("// not an app source", encoding="utf-8")
        link = self.root / "UI/Link.swift"
        try:
            link.symlink_to(destination)
        except OSError:
            self.skipTest("Creating symlinks requires Windows Developer Mode or permission.")
        with self.assertRaises(ValueError):
            project.app_sources(self.root)
        link.unlink()
        generated = self.root / "Charliflix.xcodeproj"
        generated.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(ValueError):
            project.generate(self.root, "0.3.25")
        self.assertFalse((outside / "project.pbxproj").exists())

    def test_info_plist_uses_build_device_family_without_transport_exceptions(self):
        with Path(__file__).with_name("Info.plist").open("rb") as source:
            info = plistlib.load(source)
        self.assertNotIn("UIDeviceFamily", info)
        self.assertEqual(info["CFBundleIdentifier"], "$(PRODUCT_BUNDLE_IDENTIFIER)")
        self.assertEqual(info["CFBundleDisplayName"], "Charliflix")
        self.assertNotIn("NSAppTransportSecurity", info)


if __name__ == "__main__":
    unittest.main()
