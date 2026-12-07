"""Generate the dependency-free tvOS Xcode project from checked-in Swift sources.

The generated project contains no signing identity, provisioning profile, secrets,
or machine-specific paths. Run again after adding/removing app Swift files.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET

NAME = "CharliflixTV"
BUNDLE_ID = "com.charliflix.tvOS"
PROJECT = "Charliflix.xcodeproj"
EXCLUDED = {"Tests", PROJECT, "DerivedData", "build"}


def quote(value: str) -> str:
    return json.dumps(value, ensure_ascii=False)


def object_id(value: str) -> str:
    return hashlib.sha256(("charliflix-tvos:" + value).encode()).hexdigest()[:24].upper()


def app_sources(root: Path) -> list[str]:
    root = root.resolve()
    found = []
    for directory, directories, filenames in os.walk(root, followlinks=False):
        current = Path(directory)
        for name in list(directories):
            child = current / name
            if child.is_symlink():
                raise ValueError("The tvOS source tree must not contain directory symlinks.")
        directories[:] = sorted(name for name in directories if not name.startswith(".") and name not in EXCLUDED)
        for name in sorted(filenames):
            if not name.endswith(".swift") or name == "Package.swift":
                continue
            file = current / name
            if file.is_symlink() or not file.is_file() or not file.resolve().is_relative_to(root):
                raise ValueError("The tvOS source tree must contain regular files within its root.")
            relative = file.relative_to(root).as_posix()
            if any(ord(char) < 32 or ord(char) == 127 for char in relative):
                raise ValueError("A Swift source filename contains a control character.")
            found.append(relative)
    return sorted(found)


def version_values(version: str) -> tuple[str, int]:
    if not re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version):
        raise ValueError("Use a stable numeric X.Y.Z application version.")
    major, minor, patch = map(int, version.split("."))
    if major > 999 or minor > 999 or patch > 999:
        raise ValueError("Version components must fit the native build-number mapping.")
    return version, max(1, major * 1_000_000 + minor * 1_000 + patch)


def scheme(target: str) -> bytes:
    root = ET.Element("Scheme", {"LastUpgradeVersion": "1600", "version": "1.3"})
    build = ET.SubElement(root, "BuildAction", {"parallelizeBuildables": "YES", "buildImplicitDependencies": "YES"})
    entries = ET.SubElement(build, "BuildActionEntries")
    entry = ET.SubElement(entries, "BuildActionEntry", {key: "YES" for key in ("buildForTesting", "buildForRunning", "buildForProfiling", "buildForArchiving", "buildForAnalyzing")})

    def reference(parent: ET.Element) -> None:
        ET.SubElement(parent, "BuildableReference", {"BuildableIdentifier": "primary", "BlueprintIdentifier": target, "BuildableName": NAME + ".app", "BlueprintName": NAME, "ReferencedContainer": "container:" + PROJECT})

    reference(entry)
    test = ET.SubElement(root, "TestAction", {"buildConfiguration": "Debug", "selectedDebuggerIdentifier": "Xcode.DebuggerFoundation.Debugger.LLDB", "selectedLauncherIdentifier": "Xcode.IDEFoundation.Launcher.LLDB", "shouldUseLaunchSchemeArgsEnv": "YES"})
    ET.SubElement(test, "Testables")
    launch = ET.SubElement(root, "LaunchAction", {"buildConfiguration": "Debug", "selectedDebuggerIdentifier": "Xcode.DebuggerFoundation.Debugger.LLDB", "selectedLauncherIdentifier": "Xcode.IDEFoundation.Launcher.LLDB", "launchStyle": "0", "useCustomWorkingDirectory": "NO", "ignoresPersistentStateOnLaunch": "NO", "debugDocumentVersioning": "YES", "allowLocationSimulation": "YES"})
    reference(ET.SubElement(launch, "BuildableProductRunnable", {"runnableDebuggingMode": "0"}))
    profile = ET.SubElement(root, "ProfileAction", {"buildConfiguration": "Release", "shouldUseLaunchSchemeArgsEnv": "YES", "savedToolIdentifier": "", "useCustomWorkingDirectory": "NO", "debugDocumentVersioning": "YES"})
    reference(ET.SubElement(profile, "BuildableProductRunnable", {"runnableDebuggingMode": "0"}))
    ET.SubElement(root, "AnalyzeAction", {"buildConfiguration": "Debug"})
    ET.SubElement(root, "ArchiveAction", {"buildConfiguration": "Release", "revealArchiveInOrganizer": "YES"})
    ET.indent(root, space="  ")
    return ET.tostring(root, encoding="utf-8", xml_declaration=True) + b"\n"


def render(root: Path, version: str) -> dict[str, bytes]:
    sources = app_sources(root)
    if not sources:
        raise ValueError("No app Swift sources exist in the tvOS directory.")
    version, build_number = version_values(version)
    ids: dict[str, str] = {}

    def ident(key: str) -> str:
        result = object_id(key)
        if result in ids and ids[result] != key:
            raise ValueError("Generated Xcode identifier collision.")
        ids[result] = key
        return result

    project, target = ident("project"), ident("target")
    main, source_group, product_group, framework_group = (ident("group:" + name) for name in ("main", "sources", "products", "frameworks"))
    source_phase, framework_phase, resource_phase = (ident("phase:" + name) for name in ("sources", "frameworks", "resources"))
    product, plist = ident("product"), ident("plist")
    project_configs, target_configs = ident("configs:project"), ident("configs:target")
    frameworks = ["AVFoundation", "AVKit", "Security", "SwiftUI", "UIKit"]
    objects = []

    def add(identifier: str, body: str) -> None:
        objects.append(f"\t\t{identifier} = {{ {body} }};")

    for file in sources:
        add(ident("source-build:" + file), f"isa = PBXBuildFile; fileRef = {ident('source:' + file)};")
        add(ident("source:" + file), f"isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = {quote(file)}; sourceTree = \"<group>\";")
    for framework in frameworks:
        add(ident("framework-build:" + framework), f"isa = PBXBuildFile; fileRef = {ident('framework:' + framework)};")
        add(ident("framework:" + framework), f"isa = PBXFileReference; lastKnownFileType = wrapper.framework; name = {quote(framework + '.framework')}; path = {quote('System/Library/Frameworks/' + framework + '.framework')}; sourceTree = SDKROOT;")
    add(plist, 'isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>";')
    add(product, f"isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = {NAME}.app; sourceTree = BUILT_PRODUCTS_DIR;")
    add(source_group, "isa = PBXGroup; children = (" + ", ".join(ident("source:" + file) for file in sources) + f", {plist}); name = Sources; sourceTree = \"<group>\";")
    add(product_group, f"isa = PBXGroup; children = ({product}); name = Products; sourceTree = \"<group>\";")
    add(framework_group, "isa = PBXGroup; children = (" + ", ".join(ident("framework:" + name) for name in frameworks) + '); name = Frameworks; sourceTree = "<group>";')
    add(main, f"isa = PBXGroup; children = ({source_group}, {framework_group}, {product_group}); sourceTree = \"<group>\";")
    add(source_phase, "isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (" + ", ".join(ident("source-build:" + file) for file in sources) + "); runOnlyForDeploymentPostprocessing = 0;")
    add(framework_phase, "isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (" + ", ".join(ident("framework-build:" + name) for name in frameworks) + "); runOnlyForDeploymentPostprocessing = 0;")
    add(resource_phase, "isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (); runOnlyForDeploymentPostprocessing = 0;")
    add(target, f"isa = PBXNativeTarget; buildConfigurationList = {target_configs}; buildPhases = ({source_phase}, {framework_phase}, {resource_phase}); buildRules = (); dependencies = (); name = {NAME}; productName = {NAME}; productReference = {product}; productType = \"com.apple.product-type.application\";")
    add(project, f"isa = PBXProject; attributes = {{ BuildIndependentTargetsInParallel = YES; LastSwiftUpdateCheck = 1600; LastUpgradeCheck = 1600; TargetAttributes = {{ {target} = {{ CreatedOnToolsVersion = 16.0; ProvisioningStyle = Automatic; }}; }}; }}; buildConfigurationList = {project_configs}; compatibilityVersion = \"Xcode 14.0\"; developmentRegion = en; hasScannedForEncodings = 0; knownRegions = (en, Base); mainGroup = {main}; productRefGroup = {product_group}; projectDirPath = \"\"; projectRoot = \"\"; targets = ({target});")
    for config in ("Debug", "Release"):
        project_settings = {
            "CLANG_ENABLE_MODULES": "YES", "CLANG_ENABLE_OBJC_ARC": "YES", "SDKROOT": "appletvos",
            "SUPPORTED_PLATFORMS": "appletvos appletvsimulator", "TVOS_DEPLOYMENT_TARGET": "17.0", "SWIFT_VERSION": "5.0",
            "DEBUG_INFORMATION_FORMAT": "dwarf" if config == "Debug" else "dwarf-with-dsym",
            "SWIFT_OPTIMIZATION_LEVEL": "-Onone" if config == "Debug" else "-O",
        }
        if config == "Debug":
            project_settings.update({"ENABLE_TESTABILITY": "YES", "ONLY_ACTIVE_ARCH": "YES", "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG"})
        target_settings = {
            "CODE_SIGN_STYLE": "Automatic", "CURRENT_PROJECT_VERSION": str(build_number), "GENERATE_INFOPLIST_FILE": "NO",
            "INFOPLIST_FILE": "Info.plist", "LD_RUNPATH_SEARCH_PATHS": "$(inherited) @executable_path/Frameworks",
            "MARKETING_VERSION": version, "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID,
            "PRODUCT_MODULE_NAME": NAME, "PRODUCT_NAME": NAME, "TARGETED_DEVICE_FAMILY": "3",
        }
        for scope, settings in (("project", project_settings), ("target", target_settings)):
            body = " ".join(f"{key} = {quote(value)};" for key, value in sorted(settings.items()))
            add(ident(f"config:{scope}:{config}"), f"isa = XCBuildConfiguration; buildSettings = {{ {body} }}; name = {config};")
    for scope, identifier in (("project", project_configs), ("target", target_configs)):
        add(identifier, "isa = XCConfigurationList; buildConfigurations = (" + ", ".join(ident(f"config:{scope}:{name}") for name in ("Debug", "Release")) + "); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release;")
    text = "// !$*UTF8*$!\n{\n\tarchiveVersion = 1;\n\tclasses = {};\n\tobjectVersion = 56;\n\tobjects = {\n" + "\n".join(objects) + f"\n\t}};\n\trootObject = {project};\n}}\n"
    return {f"{PROJECT}/project.pbxproj": text.encode("utf-8"), f"{PROJECT}/xcshareddata/xcschemes/{NAME}.xcscheme": scheme(target)}


def generate(root: Path, version: str, check: bool = False) -> bool:
    root = root.resolve()
    expected = render(root, version)
    matches = True
    for relative, content in expected.items():
        file = root / relative
        if not file.resolve().is_relative_to(root) or file.is_symlink():
            raise ValueError("Generated project path must remain within the tvOS source directory.")
        current = file.read_bytes() if file.is_file() else None
        matches &= current == content
        if not check and current != content:
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(content)
    return matches if check else True


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument("--version", help="Defaults to the repository package.json version.")
    parser.add_argument("--check", action="store_true", help="Fail without editing when generated files are stale.")
    args = parser.parse_args()
    version = args.version or json.loads((args.root.resolve().parent / "package.json").read_text(encoding="utf-8"))["version"]
    if not generate(args.root, version, args.check):
        print("The generated tvOS project is stale. Run python3 tvos/generate_project.py.", file=sys.stderr)
        return 1
    print("tvOS project verified." if args.check else "Generated tvOS project and shared scheme.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
