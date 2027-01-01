# WorkBuddy Provider for Hermes Agent

把 WorkBuddy（国内版）与 WorkBuddy AI（国际版）账号中的模型，以 **Hermes 原生插件**的形态接入 Hermes Agent。

- 改编自你提供的 `workbuddy-hermes连接包`（上游为 [sixzjd/dsh-workbuddy-connect](https://github.com/sixzjd/dsh-workbuddy-connect) 0.4.1，MIT），并参照 [dingminhua/dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy) 的双供应商与功能设计。
- **不再需要** `1-登录.bat` / `2-启动.bat`、手动常驻窗口、或手写 `config.yaml` 里的 `model_aliases`。Hermes 按需拉起本地桥接，在 `hermes model` 里直接选 `workbuddy` / `workbuddy-global` 供应商的模型，账号管理全部在 Hermes 内完成。

## 安装与迁移

需要 **Hermes >= 0.23.6**（已在 v1.1.2 实测）、**Node.js ^22.19.0 或 >=24.0.0**，Windows 10/11 上已安装 WorkBuddy 桌面应用（登录走浏览器授权，不读桌面登录态）。

把整个目录放到 Hermes 的**通用用户插件目录**（不是 `model-providers` 目录）：

```bash
# macOS / Linux
cp -r hermes-workbuddy-provider ~/.hermes/plugins/workbuddy

# Windows (PowerShell)
Copy-Item -Recurse .\hermes-workbuddy-provider "$env:LOCALAPPDATA\hermes\plugins\workbuddy"

hermes plugins enable workbuddy
hermes plugins manifest ~/.hermes/plugins/workbuddy      # Windows: "$env:LOCALAPPDATA\hermes\plugins\workbuddy"
hermes plugins doctor ~/.hermes/plugins/workbuddy
hermes plugins doctor ~/.hermes/plugins/workbuddy/route  # 应显示 provider(s): workbuddy, workbuddy-global
```

> **从旧版（安装在 `plugins/model-providers/workbuddy`）迁移**：删除旧目录，把新版放到 `plugins/workbuddy` 并 `hermes plugins enable workbuddy`。凭证保存在 `<HERMES_HOME>\workbuddy-connect\data`，**不用重新登录**。同时清掉 `config.yaml` 里遗留的 `model_aliases` 条目（桥接密钥已稳定，别名不再需要，旧别名还会因 key 不一致导致 401）。

## 登录与使用

```bash
hermes auth add workbuddy          # 国内版：打印 AUTH_URL，复制到浏览器登录
hermes auth add workbuddy-global   # 国际版（可选，两个版本可并存）
hermes auth status workbuddy       # 查看已登录账号、模型数与签到状态
hermes model                       # 选择 WorkBuddy / WorkBuddy AI 下的模型
hermes chat -m workbuddy/glm-5.3 --oneshot "你好"   # 端到端验证
```

`hermes auth add` 会自动把桥接的 loopback Bearer token 写入 `<HERMES_HOME>/.env` 的 `WORKBUDDY_BRIDGE_API_KEY`，Hermes 的凭据解析才不会在 `create_client` 之前拒绝请求。

### 在 Hermes 内管理账号（不需要打开浏览器管理页）

插件导出了 Hermes Python SDK 的 `/workbuddy` 斜杠命令和 4 个工具，CLI、桌面端和消息网关里都能直接用：

| 命令 | 作用 |
|---|---|
| `/workbuddy status [cn\|global]` | 查看两版登录状态、账号列表、当前账号、模型数与签到状态 |
| `/workbuddy credits [cn\|global]` | 查看剩余积分与资源包 |
| `/workbuddy switch [cn\|global] [账号前缀]` | 切换当前账号（不带前缀时弹选择器） |
| `/workbuddy checkin [cn\|global] [on\|off\|now]` | 自动签到开关或立即签到 |
| `/workbuddy refresh [cn\|global]` | 刷新模型目录与倍率 |
| `/workbuddy logout [cn\|global]` | 清除本插件保存的该版账号 |
| `/workbuddy login [cn\|global]` | 登录指引 |

对应的模型工具：`workbuddy_status`、`workbuddy_switch_account`、`workbuddy_checkin`、`workbuddy_refresh_catalog`，Agent 可在对话里直接调用。

首次调用模型或管理命令时，插件会自动启动内嵌桥接，**端口与密钥在重启后保持不变**：

| 地址 | 用途 |
|---|---|
| `127.0.0.1:39319` | 国内版 OpenAI 兼容接口（`/v1/models`、`/v1/chat/completions`） |
| `127.0.0.1:39321` | 国际版 OpenAI 兼容接口（不再回落到临时端口） |
| `127.0.0.1:39320` | 原管理页，**可选备用**（多账号、额度、目录、签到） |

固定密钥保存在 `<dataDir>/bridge-token`（0600）并同步到 `<HERMES_HOME>/.env` 的 `WORKBUDDY_BRIDGE_API_KEY`。数据目录默认 `<HERMES_HOME>/workbuddy-connect/data`，可用 `WORKBUDDY_HERMES_DATA_DIR` 覆盖；日志为同目录 `bridge.log`。端口可用 `DSH_WORKBUDDY_CONNECT_PORT`、`DSH_WORKBUDDY_GLOBAL_CONNECT_PORT`、`WB_ADMIN_PORT` 覆盖。

## 与 dingminhua/dsh-connect-workbuddy 的能力对照

| 能力 | dingminhua (DSH 插件) | 本插件 (Hermes 原生插件) |
|---|---|---|
| 国内版 / 国际版双供应商 | `workbuddy` + `workbuddy-global` | `workbuddy` + `workbuddy-global` |
| 浏览器 OAuth 登录 | 支持 | `hermes auth add workbuddy[-global]` |
| 多账号与切换 | 账号池 + 自动轮换 | 多账号 + `/workbuddy switch` 与工具（**未实现自动轮换**） |
| 积分与倍率 | 只读积分概览、自动刷新倍率 | `/workbuddy credits` 查额度、模型目录与倍率（刷新触发） |
| 自动签到 | 支持 | `/workbuddy checkin` 支持（默认关闭） |
| 渠道校验 / 流式适配 | 持续跟进上游变更 | 沿用上传包 0.4.1 的 `lib/identity.js`、`upstream.js`、`shim.js` |
| 宿主集成 | DSH bundle / 设置卡片 | Hermes `ProviderProfile` + Python SDK `/workbuddy` 命令与工具 |

## 目录结构

```
hermes-workbuddy-provider/
├── plugin.yaml          # standalone 主清单，provides_model_providers: [route] + 4 个工具
├── __init__.py          # 导出 SDK plugin 对象
├── ui.py                # /workbuddy 斜杠命令 + 4 个管理工具（Hermes 内管理）
├── route/               # 官方规范的 companion model-provider 子包
│   ├── plugin.yaml      # kind: model-provider
│   ├── __init__.py      # register_provider(workbuddy, workbuddy_global)
│   ├── provider.py      # ProviderProfile 子类：fetch_models / create_client / auth_handler
│   ├── runtime.py       # 桥接进程按需启停、稳定密钥/端口、登录驱动、管理页 API
│   └── bridge/          # 内嵌 Node 桥接核心（来自上传包，保持原协议实现）
│       ├── login-driver.mjs
│       ├── shim-runner.mjs
│       ├── switch-account.mjs
│       ├── admin-page.html
│       └── lib/*.js
├── LICENSE              # MIT，沿用上游署名
└── tests/test_plugin.py
```

## 已在 Hermes v1.1.2 源码上验证

- `hermes plugins doctor` 主插件：`OK ... 4 tool(s)`；`route`：`OK ... provider(s): workbuddy, workbuddy-global`。
- `resolve_runtime_provider` 两版均解析到固定端口 `39319/v1`、`39321/v1`，`create_client` 返回 OpenAI 客户端，`build_api_kwargs_extras` 输出 `stream: True`。
- 桥接重启前后 `workbuddy-shim.json` 中的 `baseUrl` 与 `apiKey` 完全一致；聊天请求通过 Bearer 校验并到达 WorkBuddy 上游处理逻辑（沙盒无账号，上游返回 `not signed in`，属预期）。

## 风险与状态

- **未做真机联调**：没有 WorkBuddy 账号与 Windows 桌面环境，无法验证实际登录、上游渠道校验与真实模型回复。
- **非官方接口**：WorkBuddy 自 2026-10-20 起限制非官方客户端请求；多账号轮换额度、自动签到、本地反代可能违反服务条款并有账号受限风险。官方 WorkBuddy 客户端始终最安全。
- **更新方式**：本插件不含自更新逻辑；上游协议变动时需重新取得更新后的 `bridge/` 文件。

## 出处与许可

桥接代码改编自 `sixzjd/dsh-workbuddy-connect`（MIT，Copyright 2026 Sun Zhengnan），并参考了 `dingminhua/dsh-connect-workbuddy` 与 `yuneryun/hermes-workbuddy-provider` 的 Hermes 插件规范。本插件为社区非官方实现，与 WorkBuddy、腾讯、Nous Research 官方均无关联。
