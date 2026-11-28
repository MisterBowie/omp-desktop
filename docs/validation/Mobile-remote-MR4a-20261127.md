# R30 / MR4a Android 骨架与受保护通道

2026-11-27 至 11-28。在专用 worktree `.worktrees/mobile-remote-mr4a`、分支 `codex/mobile-remote-mr4a` 执行。基线为 MR3c `61f5be7a`，任务书提交为 `d7fa4283`。Pixel 4 XL 真机于 11 月 28 日 10:33 完成配对、锁屏、PIN 重连和桌面吊销。下文 D 表示本轮 Mac 临时目录 `/private/tmp/omp-mr4a-I86qd6QR`。规划方负责复审与提交。

## 设备、工具与选型

- `adb -d shell getprop` 实测 Google Pixel 4 XL（coral），Android 10 / API 29。WebView 为 `com.google.android.webview 157.0.8103.50`。系统声明 `android.hardware.biometrics.face`。最初实测未录入强生物识别。用户随后决定保留现有手机设置，允许系统 PIN、图案或密码。minSdk 为 24，按平台固定密钥模式，具体实测见下文。
- macOS 13.4 arm64。通过 `source "$HOME/.nvm/nvm.sh" && nvm use 24` 加载 Node v24.14.0，pnpm 10.34.5。Temurin 21.0.13.1+2 位于 `~/.cache/omp-desktop/jdk-21/Contents/Home`。`apps/mobile/scripts/android-build.sh --version` 退出 0，wrapper 报 Gradle 8.14.8、Temurin 21。Gradle 配置固定 AGP 8.13.2、Kotlin 2.2.21 和稳定版 AndroidX Biometric 1.1.0。
- Capacitor 最新 8.6.3 的官方发布时间为 2026-11-25 19:11:53 UTC，本轮选型时未满 24 小时，core、android 使用同批发布的 8.6.2。jsQR 1.4.0 随包离线解码；Gradle 直接从 pnpm 包加载 Capacitor 原生库。CLI 的官方模板仅提供启动脚本。React、Vite、工具和 tslib 复用现有锁定版本。
- 已用指定 SDK 的 `sdkmanager --sdk_root="$HOME/Library/Android/sdk" 'platforms;android-36' 'build-tools;36.0.0'` 安装，退出 0。Android 官方目录给出的 SHA-1 分别为 `2c1a80dd4d9f7d0e6dd336ec603d9b5c55a6f576`、`199ae0047ee61e842f8ee0c6d3918e44fb9a1f83`。重新计算压缩包，比对已安装的 android.jar、framework.aidl、aapt2 和 apksigner，四者内容相同。
- 解析严格检查七个字段、重复键、编码、有效期、低阶公钥与路由。客户端只在 Noise 认证桌面后发送凭证。浏览器 RACP 子入口与桌面使用同一错误类型。桌面在 Noise 中发送已验证的拒绝，客户端仅凭受保护的拒绝移除凭据。React 显示来源、公钥指纹、锁定和连接状态及只读会话计数。密封的路由和凭证作为一条原子记录写入 noBackupFilesDir。后台及锁屏丢弃 WebView 文档。
- 生产包构建基于 Rollup 模块清单审计（331 个模块），拒绝 Node 内置模块、browser-external 和 agent-host；独立的 device-test 入口载入已发布测试向量。普通 `pnpm build`、`pnpm test` 的 mobile 脚本不运行 Gradle。

## 下载与校验

Gradle 发行包与 wrapper JAR 的 SHA-256 同时比对 `services.gradle.org/distributions` 的校验端点和官方发布校验页。wrapper 从已验证的二进制发行包内提取，字节 SHA-256 为 `ad16bca46cb71bb5887c546860d93992aeee35c1fdaf4a242b0a612375d937e0`；发行包摘要还固定在 gradle-wrapper.properties。Temurin 压缩包与 Adoptium API 返回的 checksum 一致。GitHub Release 最终 URL 记录域名及完整制品路径，省略限时签名查询参数。

[Gradle 发布校验页](https://gradle.org/release-checksums/) · [Gradle 二进制校验值](https://downloads.gradle.org/distributions/gradle-8.14.8-bin.zip.sha256) · [Gradle wrapper 校验值](https://downloads.gradle.org/distributions/gradle-8.14.8-wrapper.jar.sha256)

| 文件 | 最终 URL | 实测 SHA-256 |
| --- | --- | --- |
| `adoptium.json` | [https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=aarch64&image_type=jdk&os=mac&vendor=eclipse](https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=aarch64&image_type=jdk&os=mac&vendor=eclipse) | `695f33365be7bf13b3b0b12d48ccf8bbc697027926fbb84ce88679f5bd96b3a3` |
| `agp.xml` | [https://dl.google.com/dl/android/maven2/com/android/tools/build/gradle/maven-metadata.xml](https://dl.google.com/dl/android/maven2/com/android/tools/build/gradle/maven-metadata.xml) | `d0821fb345a1660289632aa5189e11c24d7290c7f209ac27fa4756e01e997c87` |
| `android.npm.json` | [https://registry.npmjs.org/@capacitor/android](https://registry.npmjs.org/@capacitor/android) | `c30affd7762ca906ee2b1bcb90b7ab32af26f1014859fd720116f70487f7a33f` |
| `android.tgz` | [https://registry.npmjs.org/@capacitor/android/-/android-8.6.2.tgz](https://registry.npmjs.org/@capacitor/android/-/android-8.6.2.tgz) | `aa87ec857ca81453c27d62646bff4cc62e5fe9b057d935686f7d1a5eabc768b2` |
| `biometric.xml` | [https://dl.google.com/dl/android/maven2/androidx/biometric/biometric/maven-metadata.xml](https://dl.google.com/dl/android/maven2/androidx/biometric/biometric/maven-metadata.xml) | `8be9e55d8fb7f8803d83e3136f696d453faef62e1461a91ec181720c343b8963` |
| `build-tools_r36_macosx.zip` | [https://dl.google.com/android/repository/build-tools_r36_macosx.zip](https://dl.google.com/android/repository/build-tools_r36_macosx.zip) | `04e7f3a72044de4926fa038fa0e251a37bba1e1c3fb8beab6f8401bfd9eb4bf3` |
| `cli.npm.json` | [https://registry.npmjs.org/@capacitor/cli](https://registry.npmjs.org/@capacitor/cli) | `f0fb837ee3d9849513c08afc4c0a6da6160fa73cea683d75b82eb3acd0432955` |
| `cli.tgz` | [https://registry.npmjs.org/@capacitor/cli/-/cli-8.6.2.tgz](https://registry.npmjs.org/@capacitor/cli/-/cli-8.6.2.tgz) | `4ffacddb173b100a460862c91ee8562689c58c531b06bfa30cc53feb35d2f532` |
| `core.npm.json` | [https://registry.npmjs.org/@capacitor/core](https://registry.npmjs.org/@capacitor/core) | `e3a14a60e516affc2869c771d5355f2852832ddd88598998ea8c0d093eb53a2a` |
| `core.tgz` | [https://registry.npmjs.org/@capacitor/core/-/core-8.6.2.tgz](https://registry.npmjs.org/@capacitor/core/-/core-8.6.2.tgz) | `8dfe1f6bb3da95b46d63198cd5857b68445ca539a3eb490e3f80fc6d862ac387` |
| `gradle-bin.sha256` | [https://downloads.gradle.org/distributions/gradle-8.14.8-bin.zip.sha256](https://downloads.gradle.org/distributions/gradle-8.14.8-bin.zip.sha256) | `c3951dc4e2742fca979e96a3ea1159292638d2b03c212833c11c4d71a43495ee` |
| `gradle-bin.zip` | [https://release-assets.githubusercontent.com/github-production-release-asset/696192900/c6578cd8-d5d5-49a4-bef8-24389129dd1e](https://release-assets.githubusercontent.com/github-production-release-asset/696192900/c6578cd8-d5d5-49a4-bef8-24389129dd1e) | `94da89692fc3ca6d2d0ce6bb48548762ea0f1897ba444286f5c7f3759c7af651` |
| `gradle-checksums.html` | [https://gradle.org/release-checksums/](https://gradle.org/release-checksums/) | `c7b884fb80a840ad98ed4fc4f09b40163f55923716fb081bd09f5cf5220709e8` |
| `gradle-versions.json` | [https://services.gradle.org/versions/all](https://services.gradle.org/versions/all) | `4f035101d0df1bbadd47d0ebc3a68c35f00a7db73057f082b18eb8d2f318d64a` |
| `jdk.tar.gz` | [https://release-assets.githubusercontent.com/github-production-release-asset/602574963/37775515-676b-43bd-b973-bbfc80131842](https://release-assets.githubusercontent.com/github-production-release-asset/602574963/37775515-676b-43bd-b973-bbfc80131842) | `48067f2b7c958ed104a9d8a5749be7d25220b0a356b4d2d1bcfaab3e16ad0b14` |
| `jsqr.npm.json` | [https://registry.npmjs.org/jsqr](https://registry.npmjs.org/jsqr) | `60c5b631e18909f6b26b487f66a17c5e1e352f3171a1ffc0ca63206ea36915fc` |
| `jsqr.tgz` | [https://registry.npmjs.org/jsqr/-/jsqr-1.4.0.tgz](https://registry.npmjs.org/jsqr/-/jsqr-1.4.0.tgz) | `b5299b37917a1fe7a8cab9dd5cc6b8accf82663add80abe5bf7761a921cc6602` |
| `kotlin.xml` | [https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-gradle-plugin/maven-metadata.xml](https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-gradle-plugin/maven-metadata.xml) | `87559c6878ba51e203f9ad9778cf42677639886137d253ef9a2b76812c15559f` |
| `platform-36_r02.zip` | [https://dl.google.com/android/repository/platform-36_r02.zip](https://dl.google.com/android/repository/platform-36_r02.zip) | `37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e` |
| `sdk.xml` | [https://dl.google.com/android/repository/repository2-3.xml](https://dl.google.com/android/repository/repository2-3.xml) | `ae1b7f98379c17f2f78fc60bca3013a861a6528f4ca4fe33447e1563c5c1164a` |
| `wrapper.sha256` | [https://downloads.gradle.org/distributions/gradle-8.14.8-wrapper.jar.sha256](https://downloads.gradle.org/distributions/gradle-8.14.8-wrapper.jar.sha256) | `8e0bce2b2a3d93be4d190966f2f55976b49b37ff828c50b53d1a0d751ce924e4` |

| npm 压缩包 | 官方 dist.integrity 与下载包实测 SHA-512 |
| --- | --- |
| @capacitor/core 8.6.2 | `sha512-UEb9crRuqEAe2Iu2eGOEuQ8rLQxpwg7ZZIpl17UJoytEpnV1e4oXXW0K7yYS2NsCOGmJjyLeKjNlgG7tkAoX8g==` |
| @capacitor/android 8.6.2 | `sha512-dWXnXmOVTtxU91n5h11MzoQ7PAMjyzU1qguw0mBJZiwSuhGvLKTG/IlsQ75H8qeE0a1acV2f573x15wYvyzuVA==` |
| @capacitor/cli 8.6.2 | `sha512-3HeNPX3cEWBSljJT0sJviZCxXRoToTLAufhUcIJh+JMj1xOhLFZpuj8oFRnJ0kNYAf7DIBHQDmilIXloK9+YYg==` |
| jsqr 1.4.0 | `sha512-dxLob7q65Xg2DvstYkRpkYtmKm2sPJ9oFhrhmudT1dZvNFFTlroai3AWSpLey/w5vMcLBXRgOJsbXpdN9HzU/A==` |

## 隔离验收

Docker 显式使用 desktop-linux，引擎 20.10.17。镜像 ID `sha256:760331fe68edca27b5272287733cfed897ca73a2dd352792da561d139bbaba9b`。专用容器 `omp-mr4a-i86qd6qr` 通过 `--pull=never -p 127.0.0.1::4000` 启动。主机实际端口 58018。先等待回环 `/ready` 返回 200。测试用新 CA 和 IP SAN 为 127.0.0.1 的单独叶证书。OMP 夹具沿用 MR3c 的临时项目、本地脚本化 FakeProvider、安装包 Resources 中的已校验 OMP 和 host-core，以及本轮源码构建的 gate。Electron 使用临时 profile 及 mock keychain。

| 验证命令（从 app 执行） | 退出码 | 观测 |
| --- | --- | --- |
| `pnpm --filter @pi-desktop/mobile test` | 0 | 20/20。覆盖解析、过期、低阶键、非规范编码、真实 Noise 和注入传输、认证拒绝、公共断线及锁定后的迟到解锁。 |
| `pnpm --filter @pi-desktop/mobile build`、`pnpm --filter @pi-desktop/mobile typecheck` | 各 0 | 生产 Web 包及 TypeScript 检查通过。 |
| `node --test --test-reporter=tap apps/desktop/test/mobile-relay/device-client.test.mjs` | 0 | 1/1。生产客户端经真实中继配对、读到桌面创建的会话，主动关闭后使用原凭据新建通道，收到加密吊销且随后认证失败。 |
| `pnpm -r --workspace-concurrency=1 --no-bail --filter @pi-desktop/{shared,mobile-relay,agent-host,omp-runtime,racp,host-runtime,i18n} test --maxWorkers=2`（逐包传入 filter） | 0 | 1775/1775。各包依次 1012、21、50、610、21、36、25。 |
| MR3c 同组 20 文件的 `node --test --test-concurrency=2`，以及边界、设置页、导航 3 文件 | 各 0 | 210/210 及 11/11。实际命令记录在 D/regress.zsh。 |

首次沙箱内 adb 无法监听 5037，Docker 客户端格式化空服务端状态失败。在获得宿主访问权限后读到设备和引擎。第一次离线解析缺少 registry 元数据，改从 npm 官方核验，最终仅插入本轮 importer、依赖和 snapshot。原树的依赖按 MR3c 方法 APFS 复制，启动器路径已重定向至本 worktree。首次 Android 配置提前读取尚未注册的 preDebugBuild 任务，已改为延迟绑定。首次 Electron IPC 测试缺少本轮生产 preload，待完整桌面生产构建后复验。

## Android 构建和真机自动化

- `OMP_MOBILE_TEST_CA="$D/tls/ca.pem" apps/mobile/scripts/android-build.sh --console=plain --dependency-verification strict -PdeviceFixture=true :app:assembleDebug :app:processReleaseResources` 退出 0，82 个 Gradle 任务，24 秒。APK 的 SHA-256 为 `73217416be6a70d93a3d88cfb334b7e186243e7a17734405de3a94f90a4676ce`。前一轮发现 Capacitor 库默认查找 35.0.0，改为与应用一致的已验证 36.0.0。严格校验还发现 AGP 按构建平台动态解析 AAPT2；对 macOS JAR 和 POM 独立比对 Google Maven 校验值后加入清单。
- 比较 debug APK 内的 DER 与当轮 CA 公钥证书，字节相同。检查 release 变体的合并清单及链接后的资源包，均无测试 CA 和调试网络配置，清单为 `allowBackup=false`、`usesCleartextTraffic=false`。测试未在手机系统安装 CA。
- Gradle 严格清单内 819/819 项根据官方仓库复验。TSV 记录最终文件 URL、实测 SHA-256 及独立验证方式，含直接依赖的附加校验项。三项 Kotlin metadata 使用官方 Gradle Module Metadata 所指向的制品文件名。pnpm YAML 将本轮 mobile importer、RACP → mobile-relay 工作区边和三个新增 npm 包/snapshot 移除后与原锁文件结构相同。根仓库对 Vitest 的 override 同样适用于新 importer，实际版本 4.1.12。[Gradle 校验配置](../../app/apps/mobile/android/gradle/verification-metadata.xml) · [Gradle 最终下载 URL 与哈希](Mobile-remote-MR4a-20261127-gradle.tsv)
- `adb -d install -r app-debug.apk` 返回 Success。单独授予相机权限；ADB reverse 仅连接本机临时 TLS 端口 52730。CDP forward 指向该包的 WebView PID。首次启动时手机处于系统锁屏，应用丢弃前台页面。用户亲自解锁后继续。
- 在 `app/` 运行 `node apps/mobile/scripts/inspect-device.mjs <forward-port>`。Pixel WebView 两份公开向量的双向字节、OMP 两条握手、握手哈希、三个记录摘要与 Node 的输出完全相等。篡改标签、重放、反射、乱序、截断、超限、降级及帧类型错误八种输入均在应用派发前关闭。完整比较结果的 SHA-256 为 `23f610f740252982a5f07f60efd525b446cfc17652ecf7b2e06082a177f95c68`。
- 真机首次检查的 localStorage、sessionStorage、IndexedDB、CacheStorage、Cookie 均为 0。自动经 Home 键切后台，再启动 Activity，复查同一向量和五项存储通过，返回配对入口。此时无设备凭证，系统插件返回 `BiometricManager.canAuthenticate(BIOMETRIC_STRONG) = 11`（BIOMETRIC_ERROR_NONE_ENROLLED）。
- MR3c 真实中继场景 12/12、退出 0，总时长 429.01 秒。完整 `pnpm typecheck`（含桌面生产构建）、`pnpm lint`、`pnpm docs:check` 和架构脚本均退出 0。生产 preload 构建后隔离 Electron IPC 重跑 1/1、退出 0。


## 设备凭据策略变更与现场记录

2026-11-27 用户决定保留现有 Pixel 锁屏，允许系统设备凭据。Android API 30 起采用 `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG | AUTH_DEVICE_CREDENTIAL)`，只将系统认证返回的 CryptoObject 用于加解密。API 24–29 有强生物识别时保留逐次验证；其余在每次解锁前启动系统设备凭据确认，使用 15 秒 Keystore 窗口。配对前核对 `isDeviceSecure`。旧 Android 先确认凭据再消费二维码，避免在系统凭据页持有尚未落盘的设备令牌。模式保存在原子记录的公开头部，并作为 AES-GCM 附加认证数据。移除安全锁屏或密钥失效时清除旧记录。

- Pixel 实测 `isDeviceSecure=true`，AndroidX `canAuthenticate(BIOMETRIC_STRONG)=11`（未录入），`canAuthenticate(DEVICE_CREDENTIAL)=-2`（该 AndroidX/API 组合不支持单独查询）。API 29 因此选择 `DEVICE_CREDENTIAL_WINDOW`，系统使用现有 PIN，有效期 15 秒。
- 真机扫码后，CDP 观测到确认页展示 `wss://127.0.0.1:52730` 和完整的 64 位十六进制指纹。用户随后确认已点配对并在系统界面完成 PIN。下一次观察时凭证记录为空、手机返回配对页，桌面活动设备数 0、仅剩 1 条桌面控制 TLS 连接。本次二维码在 01:53:05（北京时间）到期，01:54 的检查尚未得到设备签发证据。仅从这些结果无法判定 PIN 回调、有效期和 WebView 可见事件的先后。
- 新增一项迟到前台事件的回归。系统凭据页引起的隐藏与显示成对处理；完成系统确认后到达的可见事件保留正在进行的连接。修正版 mobile 单测 21/21，TypeScript、生产 Web 和 device-test 构建均退出 0。离线严格 Gradle 构建（82 项任务）及 release 资源处理退出 0，修正版 APK SHA-256 为 `0678c5f95d8f59600946e5786f59d6c347d71fd96b0adafd344843a8292dbc3d`。ADB 安装返回 Success。再次建立 WebView 通道时连接被拒，宿主 `adb devices` 返回空清单。
- 11 月 27 日结束时仅有配对前的泄漏检查。按测试进程 PID 检查 22 条日志，bearer、配对链接、测试设备标签和私钥标记命中数均为 0。11 月 28 日带有效授权的真机结果见下表。

回归用例复现了一个会中断连接的事件顺序。系统 PIN 界面盖住 WebView，原生验证已返回，连接正在建立，WebView 此时才上报恢复可见。原控制器在恢复可见时重做初始化，初始化会中止当前操作。修复后，只有普通后台切换触发重新初始化，系统验证引起的可见性变化保留当前操作。11 月 27 日那次 PIN 操作没有逐事件时间戳，因而无法将它的失败单独归因于这个竞态。[控制器](../../app/apps/mobile/src/controller.ts) · [迟到可见事件的回归用例](../../app/apps/mobile/test/mobile.test.ts)

## 复验入口

从 `app/` 运行，D 为只属于本轮的临时目录。每轮重新生成 CA 与回环叶证书，`OMP_E2E_TLS_CERT`、`OMP_E2E_TLS_KEY`、`NODE_EXTRA_CA_CERTS` 分别指向叶证书、私钥和 CA 证书。把公开 CA 通过 `OMP_MOBILE_TEST_CA` 交给 debug 资源任务。APK 未提交。发行包和 JDK 官方稳定入口分别是 [Gradle 8.14.8](https://github.com/gradle/gradle-distributions/releases/download/v8.14.8/gradle-8.14.8-bin.zip) 和 [Adoptium Temurin 21.0.13.1+2](https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_aarch64_mac_hotspot_21.0.13.1_2.tar.gz)。

```sh
source "$HOME/.nvm/nvm.sh"
nvm use 24
pnpm --filter @pi-desktop/mobile android:fixture
node apps/desktop/test/mobile-relay/device-fixture.mjs
```

夹具输出本轮 TLS 端口。用 `adb -d reverse --no-rebind tcp:<TLS端口> tcp:<TLS端口>` 映射，`adb -d install -r apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk` 安装，再启动 `net.misterbowie.ompremote/.MainActivity`。通过 `adb -d forward tcp:0 localabstract:webview_devtools_remote_<PID>` 取得端口。运行 `node apps/mobile/scripts/inspect-device.mjs <端口>` 比对 Node 与真机并检查存储；末尾传入 `scan` 可打开相机。向夹具的标准输入发送 `offer` 后在本地临时窗口打开其 HTML。用户在手机比较指纹、确认、输入系统凭据。夹具命令 `status` 只显示授权数量和 TLS 连接数，`revoke` 吊销唯一活动设备，`close` 清理临时页面和桌面夹具。系统 PIN 始终由用户在系统界面输入。

## 2026-11-28 重连与系统相机权限

Pixel USB 恢复后复查 desktop-linux 20.10.17，专用中继仍在运行，`/ready` 返回 200。本次使用 D/device-28-Y7TFT5 的新 CA 和叶证书。离线严格构建退出 0。debug APK SHA-256 为 `11bd1173e4aa356b85908ccd31b9ff1f7f535fd371c6027f0b16cf4e4e6ce605`，包内 DER 与本轮 CA 相等，公开证书 SHA-256 为 `2ca127ea492df44cb088fbbe1cdb51bc3a622834d210fdae26a2bbb77d1d7253`。

按用户要求执行 `adb -d install -r`，再 `adb -d shell pm revoke net.misterbowie.ompremote android.permission.CAMERA`。打开相机前实测授权为 false。01:55:27 WebView 通过真实 WSS 与本地夹具协商成功。点击扫码后，随包页面调用 `navigator.mediaDevices.getUserMedia`；Capacitor 将请求交给系统，01:55:29 观察到 GrantPermissionsActivity。01:55:33 权限变为 granted，用户确认亲自在系统弹窗点了「允许」。01:55:35 确认相机轨道 live 且视频有尺寸。01:56:21 成功从摄像头解码，确认页显示本轮来源及完整指纹。摄像头帧和二维码均未写入证据。

02:00:35，二维码在用户点「确认并配对」前到期，WebView 返回配对页。`verify-device.py` 记录失败并执行清理。10:18 运行 `verify-repeat.py`，沿用同一 APK、当日 CA 和用户授予的相机权限。WebView 再次通过 WSS 预检，权限为 granted，视频轨道为 live。脚本重新签发五分钟的二维码，等待扫码期间自动换码。已扫到的码保留至用户确认或自然到期。

## 11 月 28 日真机结果

在工作树根目录加载 `D/device-28-Y7TFT5/env.sh` 后，首次运行 `python3 "$D/device-28-Y7TFT5/verify-device.py"`，复验运行 `python3 "$D/device-28-Y7TFT5/verify-repeat.py"`。两次运行前均确认中继 `/ready` 为 200。首次到期进入失败分支。复验在 10:33:52 记录 `PASS`，其后清理夹具时超时，外层命令实际退出 **1**。现场进度保存在当日临时目录的 `progress`，时间为北京时间。

| 时间 | 手机、桌面与中继的观测 |
| --- | --- |
| 10:18:09–10:30:57 | 真机与 Node 向量一致，8 种异常输入均拒绝。WebView 经 USB reverse 连到本轮 WSS。已有相机授权生效。扫码后确认页显示预期来源和 64 位十六进制指纹。 |
| 10:33:22–10:33:29 | 用户确认配对并完成系统 PIN 验证。手机进入 connected，读到 1 个会话。桌面记录 1 个有效授权，测试 TLS 边缘有 3 条连接。插件返回 `isDeviceSecure=true`、strong 为 11、device credential 为 -2，持久化模式为 `DEVICE_CREDENTIAL_WINDOW`，Keystore 时限 15 秒。 |
| 10:33:29 | `adb -d exec-out run-as net.misterbowie.ompremote cat no_backup/paired-desktop` 的输出仅在内存检查。原子记录 236 字节，公开头部为版本 1、模式 3。记录中未检出 bearer 前缀或明文路由。 |
| 10:33:31 | `adb -d shell input keyevent KEYCODE_SLEEP` 后，系统 keyguard 为 true。桌面仍有 1 份授权，TLS 连接从 3 降至 1，只余桌面控制连接。 |
| 10:33:41–10:33:51 | 用户解锁屏幕后，WebView 显示 locked 且本机仍已配对。再次输入系统 PIN 后，手机用保存的凭证和固定的桌面公钥建立新通道，仍读到 1 个会话。桌面授权为 1，TLS 连接为 3。 |
| 10:33:52 | 夹具执行桌面 `revoke`。手机返回 pair，插件报告 `paired=false`，包内 `no_backup` 目录为空。桌面有效授权降至 0，TLS 连接降至 1。 |

首次连接、重连和吊销后的 CDP 检查均读得 localStorage、sessionStorage、IndexedDB、CacheStorage 和 Cookie 各 0 项。测试以合成设备名走正常配对路径。按应用 PID 读取 logcat 的 main 和 crash 缓冲区，首次连接检查 7 行，吊销后检查 19 行。两次对 bearer、配对链接、合成设备名及私钥头的命中数均为 `[0, 0, 0, 0]`。脚本仅输出计数。

**夹具退出。** 外层脚本发送 `close` 后保持标准输入管道打开。Node 24 的最小复现显示，退出 readline 循环后子进程仍然存活，收到 EOF 后退出 0。独立桌面夹具现主动释放输入管道。通过 `python3 "$D/wrapup-fixture.py"` 在新隔离夹具中签发临时二维码、保持父进程管道打开并发送 `close`，子进程在 0.04 秒内退出 0，二维码目录和 TLS 监听均已消失。首次关闭复验错误地要求刚启动时只有 1 条 TLS 连接，退出 1。修正检查后实测启动时 0 份授权、2 条 TLS 连接，关闭后监听端口拒绝连接。[桌面真机夹具](../../app/apps/desktop/test/mobile-relay/device-fixture.mjs)

**前后台与卸载。** 从吊销后的配对页执行 HOME 并重新启动 MainActivity，CDP 观察到新文档的 `performance.timeOrigin`、pair 页面、`paired=false` 及五项 Web 存储为 0。Android 拒绝 `ss -nt` 访问 netlink，故未采用该命令打印的套接字数。锁屏和吊销时的通道关闭由上表中的 TLS 边缘实测。`adb -d uninstall net.misterbowie.ompremote` 返回 Success，随后 `pm list packages` 确认包已移除。按手机、端口和 WebView PID 对照测试记录，本轮 forward 和 reverse 剩余各 0 项。

## 10:33 真机版本的回归

11 月 27 日的手机单测 21/21、生产客户端真实中继 1/1、三文件设置测试 11/11 和隔离 Electron 1/1 均通过。同期 `pnpm typecheck`（含桌面生产构建）和架构检查均退出 0。此真机版本的最后一处产品改动是 11 月 27 日 12:47 的手机可见性修复，已由当天 15:55 的 21 项单测和 11 月 28 日的设备实测覆盖。11 月 28 日上午的验收改动在桌面真机夹具和 CDP 验收脚本。手机 APK 采用 11 月 28 日 01:55 验收时的构建。

首次七包与桌面全组日志早于后续共享 RACP 和 i18n 改动。11 月 28 日从 `app/` 以 Node v24.14.0 重新运行下列检查。设备凭据与已安装应用数据保持隔离。[MR3c 的 20 文件基线](Mobile-remote-MR3c-20261124.md)

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm -r --workspace-concurrency=1 --no-bail --filter @pi-desktop/shared --filter @pi-desktop/mobile-relay --filter @pi-desktop/agent-host --filter @pi-desktop/omp-runtime --filter @pi-desktop/racp --filter @pi-desktop/host-runtime --filter @pi-desktop/i18n test --maxWorkers=2` | 0 | 1775/1775，详见 D/28-packages.log。 |
| `node --test --test-concurrency=2`，文件清单为下列命令的第一行 | 0 | 19 个文件，202/202。D/28-desktop.log。 |
| `node --test apps/desktop/test/omp-session-host-mutation-gates.test.mjs` | 0 | 单独补跑遗漏的 1 个文件，8/8。两次清单的并集与 MR3c 的 20 个文件完全一致，共 210/210，跳过 0。D/28-desktop-gates.log。 |
| `pnpm docs:check` 和 `pnpm lint` | 各 0 | 双语规范 82 对、文档 529 页，lint 检查 96 个文件。 |

```sh
node --test --test-concurrency=2 apps/desktop/test/{agent-host-bridge-per-turn-ceiling,asktool-card-custom-answer,bootstrap-settings-resilience,composer-permission-mode,omp-host-tool-adapter,omp-host-tool-bridge,omp-only-remote-hosts,omp-session-bridge,omp-session-configure-ipc,omp-session-configure,omp-session-failclosed,omp-session-ipc-result,omp-session-ownership,omp-start-handler-semantics,omp-terminal-delivery,permission-inline,omp-session-concurrent-approval-e2e,racp-remote-host-client,mobile-relay-boundary}.test.mjs
node --test apps/desktop/test/omp-session-host-mutation-gates.test.mjs
```

本日第一次完整重跑 MR3c 中继场景前，`/ready` 返回 200。运行期间 `pmset -g log` 显示 Mac 多次进入深度休眠。Node 汇总 6 项通过、1 项失败、5 项取消，退出 1。失败项为截断消息恢复时 `turn/start` 超时，5 个场景超过 180 秒期限。这轮日志为 D/28-mobile-e2e.log。

Mac 唤醒后再次核对引擎为 20.10.17，`/ready` 为 200。用同一候选、容器、卷和原有测试期限重跑。`caffeinate -i` 的防空闲休眠请求随测试进程结束。最终 **12/12 通过，退出 0**，失败、取消、跳过均为 0，用时 266.98 秒。日志为 D/28-mobile-e2e-awake.log。

```sh
DOCKER_CONTEXT=desktop-linux docker info --format '{{.ServerVersion}}'
curl --noproxy '*' --fail --silent --show-error --max-time 4 --write-out ' %{http_code}\n' http://127.0.0.1:58018/ready
/usr/bin/caffeinate -i node --test --test-reporter=tap --test-concurrency=1 apps/desktop/test/mobile-relay/{pair,data,resync,scenarios}.test.mjs
```

## 清理与交接

删除前核对了本轮容器 ID `df59685d82e81695b03abc8d2e19e9f460828d3059cc0ffd1ecdd0bcba2cbe27` 及其唯一匿名卷。执行以下命令，删除退出 0。随后两项检查均退出 1，分别返回 `No such container` 和 `No such volume`。

```sh
DOCKER_CONTEXT=desktop-linux docker rm -fv omp-mr4a-i86qd6qr
DOCKER_CONTEXT=desktop-linux docker container inspect --format '{{.Id}}' omp-mr4a-i86qd6qr
DOCKER_CONTEXT=desktop-linux docker volume inspect --format '{{.Name}}' 47db7e3310c650fa08422a2f8c8c24185e805912b80d17fad03d9d8c8ddb112e
```

Mac 上移除了两轮的 4 份 CA / TLS 私钥、4 个二维码窗口 profile 及 1 个旧的空二维码目录。复查专用临时目录内私钥文件为 0，夹具二维码页面为 0。JDK 21、SDK 36 和 Gradle 缓存按用户决定保留。Git 变更和证据中检出的完整 bearer、可兑换链接及私钥头均为 0。`git diff --check` 退出 0，暂存区为空。

真机覆盖 Pixel 4 XL 的 API 29 系统 PIN 模式。API 30+ 的组合逐次授权和已录入强生物识别的逐次授权已经编译，本轮无对应的真机操作记录。MR4a 交规划方复审及提交，下一阶段为 MR4b Android 会话界面。[Android 工程](../../app/apps/mobile) · [共享浏览器客户端](../../app/packages/racp/src/mobile-client.ts) · [Keystore 插件](../../app/apps/mobile/android/app/src/main/java/net/misterbowie/ompremote/DeviceVault.kt) · [任务看板](../04-task-board.md) · [交接](../../HANDOFF.md)

## 2026-11-28 规划复审 F1、F2

F1 补上系统验证返回 `LOCKED` 时的重试提示。桌面仍会保留已签发而手机未能加密保存的授权，F2 会显示该设备的名称，提示用户在桌面设置的设备列表中吊销后重新配对。两条提示覆盖八种语言，显示的名称与桌面收到的名称一致。凭证保存成功后首次连接失败时，手机保留凭证供下次解锁。中英文运行时规范第 4 节第 3 项已同步。[配对控制器](../../app/apps/mobile/src/controller.ts) · [八种语言](../../app/packages/i18n/src/mobile.ts) · [回归用例](../../app/apps/mobile/test/mobile.test.ts)

**10:33 的真机 PASS 来自修改提示前的 APK。** 本次差异为手机界面提示及其触发条件，由单元测试验证。按复审要求，未再次安装 APK 或运行真机、桌面及中继场景。

| 从 `app/` 使用 NVM Node v24.14.0 执行 | 退出码 | 观测 |
| --- | --- | --- |
| `pnpm --filter @pi-desktop/i18n build` 和 `pnpm --filter @pi-desktop/i18n test` | 各 0 | 生成最新文案，i18n 测试 25/25。 |
| `pnpm --filter @pi-desktop/mobile test` | 0 | **32/32**。覆盖首次验证取消、已有凭证解锁取消、八种语言的带名吊销提示、保存中断及保存后首次连接失败。含美元符号的设备名逐字显示。 |
| `pnpm --filter @pi-desktop/mobile typecheck` 和 `pnpm --filter @pi-desktop/mobile build` | 各 0 | 类型检查通过，Vite 生产包审计 331 个模块。 |
| `pnpm lint` 和 `pnpm docs:check` | 各 0 | lint 检查 96 个文件，双语规范 82 对、文档 529 页。 |
| `env -u OMP_MOBILE_TEST_CA apps/mobile/scripts/android-build.sh --offline --console=plain --dependency-verification strict :app:assembleDebug` | 0 | 56 个 Gradle 任务，耗时 10 秒。普通 debug APK 的 SHA-256 为 `797dac0e791e86a096a4c21a5e5576f44ca05dd79b624a9cd1e7a0c07774dd67`。 |

用 Python ZipFile 核对 APK 中全部 3 个 Web 资源与本轮 `dist/` 逐字节一致，确认新提示已打包。独立检查退出 0。各命令日志位于 D/notice-*.log。

## 规划模型复审（2026-11-28）

结论：通过，F1、F2 修复后提交。

规划方独立核对：

- **release 包**：`dist/` 中没有 `ompVectorResult`、`runDeviceVectors`、Node 内置模块或 `agent-host`。产物晚于全部源码。
- **网络安全配置**：main 清单不设 `networkSecurityConfig`，只信任系统 CA，禁止明文。测试 CA 只出现在 debug 清单覆盖层和构建目录 `build/fixture-res` 中，`.gitignore` 已覆盖这些构建目录。
- **凭证存储**：`SealedRecord` 用 AES-GCM 加密，128 位标签，IV 由 Keystore 生成，头部作为 AAD，经 AtomicFile 写入 `noBackupFilesDir`。云备份和设备迁移均已排除。
- **密钥策略**：配对前要求安全锁屏。API 30 起用每次验证的组合授权，API 30 以下用强生物识别或 15 秒设备凭据窗口，不接受弱生物识别。
- **手机端导入**：`@pi-desktop/racp/mobile-client` 只引用 shared、mobile-relay 和本包模块。`RacpError` 移到 `@pi-desktop/shared/racp-error`，由 agent-host 再导出，类的身份不变。
- **吊销消息**：桌面只在 Noise 通道内发送 `auth_error`，公开的关闭帧仍是 4001，不透露凭证状态。
- **依赖校验**：`verification-metadata.xml` 有 819 条 sha256。新增依赖均精确锁定：Capacitor 8.6.2、jsqr 1.4.0、androidx.biometric 1.1.0、appcompat 1.7.1。
- **真机进度记录**：规划方逐行读了 `device-28-Y7TFT5/progress` 并转达用户操作。10:33:52 的 PASS 依次包含首次连接、密封记录、日志 0 命中、锁屏断线、PIN 重连、吊销清空，与正文一致。
- **安全扫描**：源码和证据中没有私钥、完整 bearer 或个人路径。

复审过程中处理的问题：

1. **第一次真机配对被静默中止。** 系统 PIN 界面返回时，WebView 的可见事件晚于验证结果到达，触发了初始化重置。规划方先只读确认现象，再由 Codex 修复并补回归测试。
2. **收尾脚本漏跑 1 个桌面回归文件。** 补跑后合计 210/210，与 MR3c 基线一致。
3. **F1**：系统验证取消或超时（LOCKED）时没有提示。现在提示重试。
4. **F2**：桌面已签发、手机未保存时，用户不知道桌面留有一个设备。现在按设备名提示用户去桌面吊销。
5. **相机权限弹窗的实测。** 原脚本用 `pm grant` 跳过系统相机权限弹窗，规划方要求改为 `pm revoke`。用户已亲自确认点了「允许」。

不阻塞、留作后续：

- 真机只覆盖了 API 29 的设备凭据窗口。API 30 起的组合逐次授权，以及已录入强生物识别的逐次授权，在 MR4b 或 MR4c 找到对应设备后补测。
- F2 的提示只保存在内存中，App 被系统重新加载后就消失。桌面设备列表仍可看到并吊销该设备。
- 设备凭据窗口模式下，换码到保存之间受 15 秒限制。在高延迟的公网中继上是否够用，留到 MR6 官方节点实测。
