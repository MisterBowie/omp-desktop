# OMP Remote for Android

OMP Remote is the Android companion for OMP Desktop. [Installation and pairing](../../../docs/omp-remote-android.md) · [简体中文](../../../docs/omp-remote-android.zh-CN.md)

## Candidate versions

`versionName` follows the desktop release version in `app/package.json`. For each `major.minor.patch`, issue candidate numbers from 1 to 999 in increasing order. A new source revision gets a new candidate number. Rerunning the same tag preserves its version code. Reset the candidate number to 1 when the desktop version increases.

```text
versionCode = ((major * 100 + minor) * 100 + patch) * 1000 + candidate
```

Major versions 0–209 and minor and patch versions 0–99 fit the Android version-code limit. For example, `omp-remote-check-0.1.8-1` yields version name `0.1.8` and code `108001`. The next candidate for that version has code `108002`, and the first candidate for `0.1.9` has code `109001`.

## Build and verify

Use Node 24, pnpm 10.34.5, JDK 21, Android SDK 36 and Build Tools 36.0.0. Set `JAVA_HOME` and `ANDROID_HOME` to those installations. From `app/`, install and build the mobile workspace and its dependencies.

```sh
pnpm --filter '@pi-desktop/mobile...' install --frozen-lockfile
pnpm -r --filter '@pi-desktop/mobile...' build
cd apps/mobile
sh scripts/build-release.sh
python3 scripts/verify-release.py android/app/build/outputs/apk/release/app-release.apk --candidate 1
```

Gradle reads `OMP_REMOTE_KEYSTORE_PATH` (a PKCS12 file), `OMP_REMOTE_KEYSTORE_PASSWORD` (also the key password) and `OMP_REMOTE_KEY_ALIAS` from the environment. Set `OMP_REMOTE_CANDIDATE` to the tag's numeric suffix or use the local default of 1. For local validation, use a disposable keystore and pass `--fingerprint-file` to the verifier with the SHA-256 of its DER certificate as 64 lowercase hex digits. Delete the test keystore afterwards.

GitHub Actions builds new `omp-remote-check-<version>-<candidate>` tags after approval in `omp-remote-release`. The job verifies the signer against the tracked fingerprint and uploads the APK and its checksum as one artifact for seven days. [Candidate workflow](../../../.github/workflows/omp-remote-android.yml)
