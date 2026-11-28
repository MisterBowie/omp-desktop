# Install and pair OMP Remote for Android

[简体中文](omp-remote-android.zh-CN.md)

OMP Remote controls sessions running on your desktop. You need Android 7.0 or later, a secure screen lock, and an OMP Desktop build with **Settings → Mobile remote access**.

## Download and verify

The first public APK will ship with the mobile-enabled desktop. When that release is available, download its `OMP-Remote-<version>-<candidate>.apk` and `SHA256SUMS.txt` from the same release. Before publication, reviewers can download those two files from the approved candidate run under **Actions → OMP Remote Android candidate → Artifacts**. Extract the artifact ZIP first. [OMP Desktop releases](https://github.com/MisterBowie/omp-desktop/releases)

On a computer, replace the example filename below with the downloaded name. Compare the first command's output with the line for that APK in `SHA256SUMS.txt`. On Linux use `sha256sum` in place of `shasum -a 256`.

```sh
apk='OMP-Remote-<version>-<candidate>.apk'
shasum -a 256 "$apk"
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs "$apk"
```

The second command uses Android SDK Build Tools. It must succeed and show exactly one signer. Compare **Signer #1 certificate SHA-256 digest** with the project's public signing fingerprint below. Install only after both checks match. [Signing fingerprint](../app/apps/mobile/release-certificate.sha256) · [Android apksigner](https://developer.android.com/tools/apksigner)

```text
f63f1a0a602cdf252be89b3490dd0483a3d6371697faf6bf7d041db0ee9a3890
```

## Install on the phone

Transfer the verified APK to your phone and open it in Files. On Android 8 or later, if prompted, open **Settings → Allow from this source** for the app opening the APK, return and tap **Install**. On Android 7, use **Settings → Security → Unknown sources**. You can turn the setting off again after installation.

## Pair with your desktop

1. Keep OMP Desktop open. In **Settings → Mobile remote access**, enter your relay's `wss://host/ws` URL under **Custom relay URL**. For a self-hosted relay, both devices must be able to reach it and Android must trust its TLS certificate through a system CA. [Self-hosting instructions](../app/apps/relay/README.md)
2. Select **Pair phone**. Review the relay address and the access this will grant, then select **Agree and pair** to show the one-time QR code.
3. Open OMP Remote, tap **Scan QR code** and allow camera access. Scan the desktop screen. Compare the relay address and the **desktop public key fingerprint** shown on both devices. If the code expires, select **Generate a new code** on the desktop.
4. Give the phone a recognizable name, tap **Confirm and pair**, and complete the Android screen-lock or biometric prompt. Your desktop sessions appear after the connection opens.

Switching apps, locking the screen or opening an external link locks OMP Remote. When you return, tap **Unlock** and complete the system prompt to reconnect. A paired phone can reconnect without another QR code. To remove its access, revoke the device under **Paired devices** in desktop settings.
