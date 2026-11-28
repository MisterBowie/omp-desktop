"""Verify the signed APK and write its SHA256SUMS entry to stdout."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile


MOBILE = Path(__file__).resolve().parents[1]
ANDROID = "{http://schemas.android.com/apk/res/android}"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify_manifest(manifest, candidate):
    version = json.loads((MOBILE.parents[1] / "package.json").read_text())["version"]
    major, minor, patch = map(int, version.split("."))
    code = ((major * 100 + minor) * 100 + patch) * 1000 + candidate
    require(manifest.get("package") == "net.misterbowie.ompremote", "Unexpected application ID")
    require(manifest.get(ANDROID + "versionName") == version and
            manifest.get(ANDROID + "versionCode") == str(code), "Unexpected APK version")
    app = manifest.find("application")
    require(app is not None, "Missing application manifest")
    require(app.get(ANDROID + "debuggable", "false") == "false", "APK is debuggable")
    # Android apps targeting API 24+ trust system CAs by default. The debug
    # variant instead installs a networkSecurityConfig containing its fixture.
    sdk = manifest.find("uses-sdk")
    require(sdk is not None and int(sdk.get(ANDROID + "targetSdkVersion", "0")) >= 24 and
            app.get(ANDROID + "networkSecurityConfig") is None and
            app.get(ANDROID + "usesCleartextTraffic") == "false", "Unexpected network trust policy")
    return version, code


def verify_contents(apk):
    markers = ("mobile_test_ca", "ompVectorResult", "runDeviceVectors")
    encoded = [m.encode(encoding) for m in markers for encoding in ("ascii", "utf-16le")]
    with zipfile.ZipFile(apk) as archive:
        require("assets/public/index.html" in archive.namelist(), "Missing mobile web bundle")
        config = json.loads(archive.read("assets/capacitor.config.json"))
        # Capacitor 8 defaults this switch to FLAG_DEBUGGABLE, checked above.
        require(config.get("android", {}).get("webContentsDebuggingEnabled", False) is False,
                "WebView debugging is enabled")
        for entry in archive.infolist():
            data = archive.read(entry)
            require(not any(m in entry.filename for m in markers) and not any(m in data for m in encoded),
                    "Device-test content in " + entry.filename)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    parser.add_argument("--candidate", required=True, type=int)
    parser.add_argument("--fingerprint-file", type=Path, default=MOBILE / "release-certificate.sha256")
    args = parser.parse_args()
    require(1 <= args.candidate <= 999, "Expected a candidate number from 1 to 999")
    expected = args.fingerprint_file.read_text().strip()
    require(re.fullmatch(r"[0-9a-f]{64}", expected), "Invalid expected signer fingerprint")
    sdk = Path(os.environ["ANDROID_HOME"])
    certs = subprocess.check_output([sdk / "build-tools/36.0.0/apksigner", "verify", "--verbose",
                                     "--print-certs", args.apk], text=True)
    signers = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})$", certs, re.M)
    require([s.lower() for s in signers] == [expected], "APK signer does not match the expected certificate")
    xml = subprocess.check_output([sdk / "cmdline-tools/latest/bin/apkanalyzer", "manifest", "print", args.apk])
    version, code = verify_manifest(ET.fromstring(xml), args.candidate)
    verify_contents(args.apk)
    print(f"Verified OMP Remote {version} ({code}), signer {expected}", file=sys.stderr)
    print(f"{hashlib.sha256(args.apk.read_bytes()).hexdigest()}  {args.apk.name}")


if __name__ == "__main__":
    main()
