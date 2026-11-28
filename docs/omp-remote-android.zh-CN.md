# 在 Android 上安装 OMP Remote 并配对

[English](omp-remote-android.md)

OMP Remote 可以控制正在桌面端运行的会话。手机需要 Android 7.0 或更高版本，并已设置安全锁屏。桌面版的「设置」中需要有「手机远程」。

## 下载并校验

首个公开 APK 将随支持手机远程的桌面版一起发布。届时请从同一条 Release 下载 `OMP-Remote-<版本>-<候选序号>.apk` 和 `SHA256SUMS.txt`。发布前，验收人员可在 **Actions → OMP Remote Android candidate → 对应运行 → Artifacts** 下载候选压缩包，解压后校验其中的两个文件。[OMP Desktop 发布页](https://github.com/MisterBowie/omp-desktop/releases)

在电脑上将下面的文件名换成实际下载的名称。先把第一条校验命令输出的 SHA-256 与 `SHA256SUMS.txt` 中该 APK 所在行逐字比对。Linux 可用 `sha256sum` 代替 `shasum -a 256`。

```sh
apk='OMP-Remote-<版本>-<候选序号>.apk'
shasum -a 256 "$apk"
"$ANDROID_HOME/build-tools/36.0.0/apksigner" verify --verbose --print-certs "$apk"
```

第二条命令使用 Android SDK Build Tools 验签，必须成功且只有一名签名者。将输出的 **Signer #1 certificate SHA-256 digest** 与下方项目签名证书指纹比对。两项都一致后再安装。[签名指纹文件](../app/apps/mobile/release-certificate.sha256) · [Android 验签工具](https://developer.android.com/tools/apksigner?hl=zh-cn)

```text
f63f1a0a602cdf252be89b3490dd0483a3d6371697faf6bf7d041db0ee9a3890
```

## 安装到手机

把已校验的 APK 传到手机，在文件管理器中打开。Android 8 及以上如提示安装权限，在系统设置中为打开 APK 的应用开启「允许来自此来源的应用」，返回后点「安装」。Android 7 可在「设置 → 安全」打开「未知来源」。安装完成后可以关回该权限。

## 配对桌面

1. 保持 OMP Desktop 运行。在「设置 → 手机远程」的「自定义中继地址」中填入中继的 `wss://主机/ws` 地址。自建中继需要让手机和桌面都能连接，TLS 证书链须受 Android 系统 CA 信任。[自建中继说明](../app/apps/relay/README.md)
2. 点击「配对手机」，核对中继地址和授权范围，再点「同意并配对」显示一次性二维码。
3. 在 OMP Remote 点击「扫描二维码」，允许使用摄像头，对准桌面屏幕。逐项核对两端显示的中继地址和**桌面公钥指纹**。二维码过期时，在桌面生成新码。
4. 输入便于辨认的设备名，点「确认并配对」，按 Android 系统提示验证锁屏凭据或生物识别。连接成功后即可看到桌面会话。

切换应用、锁屏或打开外部链接都会锁定 OMP Remote。返回后点击「解锁」，通过系统验证即可重连。已配对的手机可以直接重连。要移除访问权，在桌面「手机远程」的已配对设备列表吊销该手机。
