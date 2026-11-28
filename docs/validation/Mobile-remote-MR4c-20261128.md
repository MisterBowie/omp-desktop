# R30 / MR4c 第一部分（2026-11-28）

第 1–5 项已完成，交规划方复审。工作树 `.worktrees/mobile-remote-mr4c`，分支 `codex/mobile-remote-mr4c`，MR4b 基线 `2790a383`，任务书 `f7f560f8`。开始时 `git status --short` 为空，两个固定参考子模块均未初始化，本轮只使用根仓库的产品源码。

| 项目 | 实测结果 |
| --- | --- |
| 正式签名证书 SHA-256 | `f63f1a0a602cdf252be89b3490dd0483a3d6371697faf6bf7d041db0ee9a3890` |
| 本地一次性测试密钥签名的 APK | SHA-256 `0e0fb23c2c69b57eaed4676c605b05f8c617b3aa7ae98345753e7781301d3b02`，3,359,108 字节 |
| 本地版本 | `net.misterbowie.ompremote`，`versionName=0.1.8`，`versionCode=108001` |
| 正式签名候选 | CI 运行 ID、APK SHA-256 和 Pixel 结果均待第 6、7 项登记 |

## 正式密钥交接

- 用项目 JDK 的 `keytool -genkeypair -storetype PKCS12 -keyalg RSA -keysize 4096 -validity 10958 -alias omp-remote` 在新建的 0700 目录生成密钥。主题为 `CN=OMP Remote, O=MisterBowie`。随机口令由操作系统熵源生成，keytool 通过 `-storepass:env` 读取。生成及 `keytool -exportcert` 均退出 0。对导出的 DER 证书取 SHA-256 得到[仓库指纹](../../app/apps/mobile/release-certificate.sha256)。
- `gh` 2.103.1 核对本地 origin、远端仓库全名、登录用户及目标环境。创建环境前确认同名环境不存在。`gh api --method PUT repos/MisterBowie/omp-desktop/environments/omp-remote-release` 与随后 GET 均退出 0，回读唯一必需审核人为 `MisterBowie`。
- 三次 `gh secret set <名称> --env omp-remote-release --repo github.com/MisterBowie/omp-desktop` 均退出 0。每次写入前重新核对仓库、环境与审核人，机密仅由标准输入传递。回读名称为 `OMP_REMOTE_KEYSTORE_BASE64`、`OMP_REMOTE_KEYSTORE_PASSWORD`、`OMP_REMOTE_KEY_ALIAS`。首次正式签名将在该环境获批的 CI 作业中验证。
- 用户副本位于 `~/Documents/OMP-Remote-signing/omp-remote.p12`，逐字节比对成功，权限为 0600。口令已写入登录钥匙串的通用密码条目 `OMP Remote release keystore`，账户 `omp-remote`，回读相符。用户确认文件与口令均已另行离线备份后，删除临时正式密钥库及其目录，再次检查用户副本存在且权限正确。备份、回读与清理各退出 0。

## 构建与依赖

环境为 macOS 13.4 arm64、NVM Node 24.14.0、pnpm 10.34.5、Temurin 21.0.13.1+2、Gradle 8.14.8、AGP 8.13.2、Kotlin 2.2.21、Android SDK 36 rev. 2、Build Tools 36.0.0、apksigner 0.9、Python 3.12.0。使用指定的 `~/.cache/omp-desktop/jdk-21/Contents/Home`、`~/Library/Android/sdk` 和 `~/.gradle`。

版本名取自桌面产品的 `app/package.json`。版本码由桌面语义版本及标签末尾递增的候选序号计算，同一桌面版本最多 999 个候选。工作流仅匹配新建的 `omp-remote-check-*` 标签，校验标签中的桌面版本及序号。签名作业使用必审环境，仓库权限为只读。APK 和 `SHA256SUMS.txt` 经校验后上传为保留 7 天的 Actions 产物。[版本规则](../../app/apps/mobile/README.md) · [候选工作流](../../.github/workflows/omp-remote-android.yml)

三项 Actions 的固定提交均经其官方仓库的 `commits/<tag>` 接口核对。CI 的 Linux Node 24.14.0 与本地使用同一版本，归档 SHA-256 取自 Node 官方发布清单。pnpm 归档的 SHA-512 取自 npm 官方版本元数据，两者都先验摘要再解压。通过 setup-java 下载 Temurin 时显式要求验签。Gradle wrapper JAR 的本地 SHA-256 与 MR4a 的官方校验相同，发行包的 `distributionSha256Sum` 在执行 wrapper 前核对。[Node 24.14.0 校验清单](https://nodejs.org/download/release/v24.14.0/SHASUMS256.txt) · [pnpm 10.34.5 元数据](https://registry.npmjs.org/pnpm/10.34.5) · [MR4a 工具链来源](Mobile-remote-MR4a-20261127.md)

从 Google Maven 下载 `aapt2-8.13.2-14304508-linux.jar`，其 SHA-1 与官方文件一致，为 `2285a625f089775f58866eccfe3e70cc3c2c7495`。独立计算的 SHA-256 为 `839609d6d776d6dd60a02aa577d97193ce3e650cf1deaabf062321e23bbd6bf6`，校验退出 0。同版 POM 已在 MR4a 清单内。[Google Maven 校验值](https://dl.google.com/dl/android/maven2/com/android/tools/build/aapt2/8.13.2-14304508/aapt2-8.13.2-14304508-linux.jar.sha1)

首次离线 release 构建退出 1，Capacitor 的 `extractReleaseAnnotations` 需要调试构建未使用的 `com.android.tools.lint:lint-gradle:31.13.2`。临时 Gradle 项目只解析 JVM 运行时类路径，解析 67 份文件，退出 0。对新增的 25 份 JAR/POM 逐个核对 Google Maven 或 Maven Central 的 SHA-1 和实际缓存文件的 SHA-256，全部匹配后才写入产品清单。此前一次解析未指定标准 JVM、一次校验未处理缓存路径省略前导零，均已修正。产品构建全程使用严格校验，release Lint 已执行。[依赖校验清单](../../app/apps/mobile/android/gradle/verification-metadata.xml)

## 本地验证

| 命令或检查 | 退出码 | 观察结果 |
| --- | ---: | --- |
| `pnpm --filter '@pi-desktop/mobile...' install --frozen-lockfile` | 0 | 使用官方 npm registry 和锁文件摘要。最终按项目既有的 hoist 设置从已核验的本轮缓存离线安装，选择 15 个工作区中的 6 个，共 170 个包。另试关闭 hoist 时 shared 缺少 Node 类型，恢复项目设置后通过。 |
| `pnpm -r --filter '@pi-desktop/mobile...' build` | 0 | Vite 生产包审计 541 个 WebView 模块。 |
| `pnpm --filter @pi-desktop/mobile typecheck`、`pnpm --filter @pi-desktop/mobile test` | 各 0 | 类型检查通过，Vitest 4.1.12，2 个文件，44/44。 |
| 缺少签名变量时 `./gradlew --offline --no-daemon --no-configuration-cache --dependency-verification strict :app:assembleRelease` | 1，预期 | 在 `:app:preReleaseBuild` 报出必需的三个变量。 |
| `sh scripts/build-release.sh --offline -PdeviceFixture=true --console=plain` | 0 | 另建一次性 RSA 密钥，设置三个签名变量与 `OMP_REMOTE_CANDIDATE=1`，并将 `OMP_MOBILE_TEST_CA` 指向测试证书。85 个 Gradle 任务，24 秒，含 `lintVitalRelease`。 |
| `python3 scripts/verify-release.py <apk> --candidate 1 --fingerprint-file <测试证书摘要文件>`、`shasum -a 256 -c` | 各 0 | 使用与 CI 相同的检查。APK v2 签名有效，单签名者。解码 Manifest 得到 target 36、禁用明文、无调试标志和额外信任配置。逐项展开 418 个 ZIP 条目，未检出测试 CA 或设备测试标记。 |
| 以上测试包改用仓库正式指纹再次验签 | 1，预期 | 明确报签名证书不匹配。测试密钥由退出处理删除，随后确认临时目录已消失。 |
| 复用验证器检查异常 Manifest 或压缩内容 | 0 | 9 个反例均遭拒绝，覆盖错误版本、调试、明文、替换 CA 配置、资源名、UTF-16 资源表、两种测试代码标记和 WebView 调试。 |
| PyYAML 6.0.3 解析工作流，`bash -n` 检查各步骤，执行标签和密钥清理脚本 | 0 | 触发条件、签名环境、3 个 Action SHA 和只读权限符合预期。8 个标签用例通过。用无秘密的占位数据实测签名成功与失败两条退出路径，临时文件均为 0600 且都已清除。额外的 actionlint 下载未获许可，该工具未运行。 |

Capacitor 8.6.2 的 `CapConfig` 默认从 `FLAG_DEBUGGABLE` 读取 WebView 调试状态，`Bridge` 将其传给 `WebView.setWebContentsDebuggingEnabled`。验证器同时检查打包的 Manifest 和 Capacitor 配置。Android API 24 起，应用使用这里验证过的默认信任配置时，只信任系统 CA。真机连接测试 CA 的行为留在第 7 项。[APK 检查](../../app/apps/mobile/scripts/verify-release.py) · [Android 信任配置](https://developer.android.com/privacy-and-security/security-config)

最终 `git diff --check` 退出 0。逐项检查本轮 14 个变更路径，8 份 Markdown 的相对链接可解析，两份指南与仓库的证书指纹一致，本地 APK 实算摘要与本记录一致。

## 交接

中英文用户指南已覆盖下载、文件摘要与签名指纹、未知来源安装、自建中继、配对及从外部浏览器返回后的解锁。[中文指南](../omp-remote-android.zh-CN.md) · [English guide](../omp-remote-android.md)

规划方复审、提交并推送本分支，创建首个候选标签 `omp-remote-check-0.1.8-1`。MisterBowie 审批且产物就绪后，按规划第 6、7 项下载复核、在 Pixel 上用物理相机扫码、验证拒绝测试 CA 并卸载。正式发布随支持手机远程的桌面版进行。[MR4c 执行说明](../08-mobile-remote-plan.md)

## 规划模型复审：第一部分（2026-11-28）

**结论**：通过。提交后推送 `codex/mobile-remote-mr4c`，并打上 `omp-remote-check-0.1.8-1` 标签，触发第一次候选构建。

**规划方独立核对**

- **外部操作**：用 `gh api users/MisterBowie` 确认审核人 ID 为 22372554。核对时仓库还没有任何 Environment。上传 Secret 的脚本每写一项前都重新核对仓库、环境和审核人；已有同名 Secret 时停止；值经标准输入传入。
- **签名密钥**：`provision-local.py` 用 `secrets.token_urlsafe(48)` 生成口令，经 `security -i` 的标准输入写入登录钥匙串，keytool 用 `-storepass:env` 读取口令。Documents 中的副本权限为 0600，所在目录为 0700。证书指纹 `f63f1a0a602cdf252be89b3490dd0483a3d6371697faf6bf7d041db0ee9a3890` 与 `release-certificate.sha256` 一致。
- **工作流固定版本**：通过 GitHub 公开 API 逐个复核 Action 的 SHA：
  - `actions/checkout` v7.0.1 → `3d3c42e5`
  - `actions/setup-java` v6.3.0 → `d1374f8a`
  - `actions/upload-artifact` v7.0.2 → `cf430e03`

  Node 24.14.0 linux-x64 的 SHA-256 与 nodejs.org 官方 `SHASUMS256.txt` 一致。
- **工作流设计**：
  - 只在新建 `omp-remote-check-*` 标签时运行，而且只在本仓库运行；作业绑定 `omp-remote-release` 环境。
  - checkout 不保留凭据，`contents: read`。
  - Secret 只出现在签名步骤里。依赖在签名之前安装，所以 npm 的安装脚本拿不到 Secret。
  - 密钥库 Base64 解码到 `RUNNER_TEMP`，步骤结束时由 trap 删除。
- **release 构建**：签名只读环境变量，`preReleaseBuild` 前检查齐全，缺少时失败，防止 AGP 产出未签名的包。`debuggable false`。`versionCode` = (主×10000 + 次×100 + 修订)×1000 + 候选号，0.1.8 的第 1 号候选为 108001，上限低于 Android 允许的 2100000000。

**拒绝的操作**：`actionlint` 是本阶段约定来源以外的第三方二进制，Codex 请求下载并执行时，规划方拒绝。改用只依赖标准库的检查，完整的语法校验在推送时由 GitHub 完成。

**留到第二部分**：

- **CI 实跑**：首次实跑时，需要用户在 GitHub 上批准 `omp-remote-release` 环境。
- **真机**：在 Pixel 上安装 CI 产物，用物理相机扫一次二维码，并确认 release 包拒绝测试 CA。
