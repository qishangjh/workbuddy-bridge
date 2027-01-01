# WorkBuddy 桥 · Android 版

把原本跑在 Termux / proot 里的 `workbuddy-connect` 桥（Node 版）封装成原生 Android App：内嵌 Node 运行时（nodejs-mobile 18.20.4），前台服务常驻，App 内开关。

## 功能

- **本机 OpenAI 兼容接口**（只监听 `127.0.0.1`）
  - 国内版：`http://127.0.0.1:39319/v1`
  - 国际版：`http://127.0.0.1:39321/v1`
  - 管理页：`http://127.0.0.1:39320`（同机任何 App 都可直接访问，无鉴权）
- **账号管理**：仓库构建默认不带账号；首次启动为未登录状态，在管理页「添加账号」完成浏览器授权，凭证保存在 App 私有目录 `files/data/`，升级不覆盖。
- **App 内控制**：总开关、运行状态、接口地址 / API Key 一键复制、账号列表与切换、立即签到、开机自启、电池优化入口、运行日志。
- **通知栏**：常驻通知显示运行状态，带「管理页」「停止」按钮。
- **管理页 WebView**：原来的 `admin-page.html` 原样复用；登录授权链接会跳到系统浏览器。
- **崩溃自愈**：Node 进程异常退出时由系统按 `START_STICKY` 重启（10 分钟内最多 4 次，超过则停止并提示）。

## 目录

```
app/src/main/assets/bridge/     JS 桥（shim-runner.mjs + lib/*.js + admin-page.html）
app/src/main/jniLibs/arm64-v8a/ libnode.so + libc++_shared.so
app/libnode/include/node/       Node 头文件
app/src/main/cpp/               JNI 启动器（node::Start + stdout 转 logcat）
app/src/main/java/...           Kotlin：Service / Compose UI / WebView / 管理 API 客户端
```

## 对桥脚本做的改动（`assets/bridge/shim-runner.mjs`）

1. **`AbortSignal.any` polyfill**：nodejs-mobile 是 Node 18.20.4，没有 Node 20 才加的 `AbortSignal.any`，启动时补上。
2. **登录改为进程内执行**：Android 上 `child_process.spawn` 不可用，原来「添加账号」会 spawn `login-driver.mjs`，现在把同样的流程（`WorkBuddyLoginClient.begin/poll` → 保存凭证）直接跑在 shim 进程里，管理页的登录交互不变。另外在 Android 上跳过了 `xclip/powershell` 剪贴板调用。

`lib/` 只保留运行必需的文件（去掉了 Hermes 插件入口 `index.js`、`adapter.js`、`atrest.js`）。

## 构建

需要 JDK 17+、Android SDK（platform 34、build-tools 34.0.0、NDK 26.1.10909125、CMake 3.22.1）。

```bash
export ANDROID_HOME=/path/to/android-sdk
./gradlew :app:assembleRelease
# 产物：app/build/outputs/apk/release/app-release.apk
```

只编译了 `arm64-v8a`；需要其他 ABI 时，把对应架构的 `libnode.so` 放进 `jniLibs/<abi>/` 并修改 `app/build.gradle.kts` 的 `abiFilters`。Release 包使用本机 debug 签名（自用方便安装）；正式分发请替换 `signingConfigs`。

## 安装与使用

1. 安装 APK（arm64-v8a，Android 8.0+）：`adb install -r app-release.apk`，或传到手机/平板点安装。
2. 打开 App，授予通知权限（Android 13+），把「桥服务」开关打开，等 2–5 秒状态变成「运行中」。
3. 建议点「电池优化 → 去设置」，把本应用设为「不优化」。
4. 点「打开管理页」→「添加账号」→ 在浏览器完成 WorkBuddy 授权；回到管理页看到账号即可。
5. 在 **XiaoAi-plug** → AI 接入 → 服务商选「OpenAI 兼容」：
   - 接口地址：`http://127.0.0.1:39319/v1`（国内版）或 `http://127.0.0.1:39321/v1`（国际版）
   - API Key：在 App「接口信息」里点「显示」再「复制」
   - 模型名：按管理页 / `/v1/models` 里的模型填

## 预置账号（可选，仅限自用）

公开仓库不包含任何凭证。若想装完即有账号，可把自己的 `data/` 目录（`accounts/`、`bridge-token`、`workbuddy-shim.json` 等）放入 `app/src/main/assets/seed/` 后再构建；文件名以点开头的文件需改成 `_dot_` 前缀（AAPT 会丢弃点文件，App 解包时会还原）。**该目录已在 `.gitignore` 中，切勿提交或分发带账号的 APK。**

## 查看运行情况

- App 内「运行日志」卡片（`files/data/shim.log` 最近 40 行）
- `adb logcat -s WBBridge` 看 Node 的 stdout/stderr 和进程退出码
- 管理页 `http://127.0.0.1:39320` 看账号、额度、模型、签到

## 注意事项

- **不要让电脑桥和平板桥同时跑同一批账号**：刷新令牌会轮换，两边同时刷新可能互相把对方的 refresh token 作废。要么只保留一处，要么各自重新登录一份。
- 桥只监听 `127.0.0.1`，同机 App 可以访问管理接口；没有对局域网/公网开放。
- 运行时是 Node 18（不是桥声明的 Node 22），目前只发现 `AbortSignal.any` 一处不兼容；若上游代码用到更多新 API，需要同步补丁或更换运行时。
