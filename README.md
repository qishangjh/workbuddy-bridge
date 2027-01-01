# WorkBuddy 桥（PC + Android）

把 WorkBuddy / WorkBuddy AI 账号里的模型（GLM-5.3、DeepSeek-V4-Pro、Kimi-K3.1、混元 hy3、MiniMax-M3 等）封装成本机 **OpenAI 兼容接口**，供 XiaoAi-plug、Hermes 等客户端使用；支持多账号、额度查看与每日签到。

> 改编自开源项目 [sixzjd/dsh-workbuddy-connect](https://github.com/sixzjd/dsh-workbuddy-connect)（MIT），去掉了对 DSH 的依赖；Android 版在其上增加了内嵌 Node 运行时与原生控制界面。本项目仅供个人学习与自用，使用前请自行评估 WorkBuddy 服务条款与账号风险。

## 仓库结构

| 路径 | 说明 |
|---|---|
| `pc/workbuddy-connect/` | **PC 版独立桥**：Node 脚本，Windows/Linux/macOS 通用；含登录驱动、OpenAI 接口、管理页（39320）、多账号切换、自动签到 |
| `pc/hermes-plugin-workbuddy/` | Hermes 原生插件版（可选）：在 Hermes 内直接选 `workbuddy` / `workbuddy-global` 模型，并用 `/workbuddy` 命令管理账号 |
| `pc/hermes-desktop-plugin-workbuddy-admin/` | Hermes 桌面端的管理面板插件（可选） |
| `android/` | **Android 版**：把桥搬进原生 App，内嵌 Node 18.20.4（nodejs-mobile）、前台服务、Compose 控制界面、WebView 管理页 |

## 接口与端口

| 端口 | 用途 |
|---|---|
| `127.0.0.1:39319` | 国内版 OpenAI 兼容接口（`/v1/models`、`/v1/chat/completions`） |
| `127.0.0.1:39321` | 国际版 OpenAI 兼容接口 |
| `127.0.0.1:39320` | 管理页（账号、额度、模型目录、签到、登录） |

所有服务只监听回环地址；请求需带 `Authorization: Bearer <bridge-token>`，密钥在数据目录的 `bridge-token` 中，App 的「接口信息」里可一键复制。

## 快速开始

### PC 版

需要 Node.js（建议 22+；桥代码本身只依赖 `node:*` 内置模块）。

```bash
cd pc/workbuddy-connect
node login-driver.mjs cn        # 打印 AUTH_URL，复制到浏览器完成登录；多账号重复执行
node shim-runner.mjs            # 启动接口 + 管理页（Windows 可直接双击 2-启动.bat）
```

浏览器打开 `http://127.0.0.1:39320` 管理账号；客户端（如 XiaoAi-plug）填：

- 接口地址：`http://127.0.0.1:39319/v1`（国际版 `39321`）
- API Key：管理页或 `data/workbuddy-shim.json` 里的 `apiKey`

更详细的说明见 [`pc/workbuddy-connect/README.md`](pc/workbuddy-connect/README.md)。

### Android 版

需要 JDK 17+、Android SDK（platform 34、build-tools 34.0.0、NDK 26.1.10909125、CMake 3.22.1）。

```bash
cd android
export ANDROID_HOME=/path/to/android-sdk
./gradlew :app:assembleRelease
# 产物：app/build/outputs/apk/release/app-release.apk（arm64-v8a，约 55 MB）
```

安装后打开 App，授权通知，打开「桥服务」开关；在 App 的「接口信息」里复制地址与 API Key，填进 XiaoAi-plug（OpenAI 兼容）。

- **公开构建不含任何账号凭证**：首次启动是未登录状态，在管理页点「添加账号」完成浏览器授权即可。
- 如需自用打包预置账号：把自己的 `data/` 按 `_dot_` 前缀规则（点文件改为 `_dot_文件名`）放进 `android/app/src/main/assets/seed/` 再构建；该目录已被 `.gitignore` 忽略，**不要提交**。
- 详细说明见 [`android/README.md`](android/README.md)。

## 安全与隐私

- 本仓库**不包含**任何 `data/`、账号 token、`bridge-token`、日志或打包了凭证的 APK；`.gitignore` 已屏蔽这些路径。
- 数据目录中的凭证等同于账号登录态，泄露即可被他人使用；请勿上传云盘、截图或提交到 git。
- 管理接口（39320）默认无鉴权、同机任何 App 均可访问（Android 版按需保留此行为）；如设备多人共用，请自行加防火墙或改绑定策略。
- 多账号轮换额度、自动签到等行为可能违反 WorkBuddy 服务条款，存在封号风险，请自行权衡。

## 许可

MIT，见 [`LICENSE`](LICENSE)。原始版权归 Sun Zhengnan（sixzjd/dsh-workbuddy-connect）所有；Android 封装与整理部分同样以 MIT 发布。
