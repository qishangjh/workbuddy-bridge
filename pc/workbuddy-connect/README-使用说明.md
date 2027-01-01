# WorkBuddy → Hermes 连接包(Windows)

把你 WorkBuddy 账号里的模型(GLM-5.3、DeepSeek-V4-Pro、Kimi-K3.1、混元 hy3、MiniMax-M3 等)
接入你电脑上的 Hermes,不需要任何厂商 API key。多账号额度轮换用。

改编自开源插件 [sixzjd/dsh-workbuddy-connect](https://github.com/sixzjd/dsh-workbuddy-connect)(MIT),
去掉了对 DSH 的依赖,登录驱动 / shim 启动器 / 账号切换可独立运行。

## 前提

- Windows 10/11,已安装 [Node.js](https://nodejs.org)(LTS 版,安装时一路下一步)
- 已安装 Hermes(脚本版或桌面版均可)

## 使用步骤

### 1. 登录 WorkBuddy 账号(每个账号做一次)

双击 `1-登录.bat`(或在本目录打开 PowerShell 运行):

```
node login-driver.mjs cn
```

它会打印一条 `AUTH_URL https://www.workbuddy.cn/login?...` 链接。
**把链接复制到你自己的浏览器里打开,登录你的 WorkBuddy 账号。**
登录完成后,脚本几秒内会显示 `SAVED account=...`,凭证自动存入 `data\` 目录。

多个账号:再跑一次 `1-登录.bat`,用另一个账号登录即可,额度叠加。

### 2. 启动本地接口(用模型时保持开着)

双击 `2-启动.bat`。它起两个服务:

- `127.0.0.1:39319` — OpenAI 兼容接口(给 Hermes 用)
- `127.0.0.1:39320` — **管理页**,浏览器打开 `http://127.0.0.1:39320`:
  账号列表、当前账号、一键切换、剩余额度(credits)、模型目录刷新、
  **每日自动签到开关**(默认关,打开后每天定时给所有账号签到领积分,
  需保持本窗口运行;也可点"立即签到"马上领)

```
[workbuddy] http://127.0.0.1:39319  signedIn=true  accounts=2
    - 账号一 (a1b2...)
    - 账号二 (c3d4...)
[admin] http://127.0.0.1:39320  ← 浏览器打开这个管理页
```

**这个窗口要一直开着,接口随窗口关闭而停。**

### 3. 配进 Hermes

打开 `data\workbuddy-shim.json`,复制 `apiKey` 的值,然后编辑 Hermes 配置
`%LOCALAPPDATA%\hermes\config.yaml`(注意别破坏缩进),加上:

```yaml
model_aliases:
  wb-glm:
    model: glm-5.3
    provider: custom
    base_url: "http://127.0.0.1:39319/v1"
    api_key: "这里粘贴 workbuddy-shim.json 里的 apiKey"
  wb-ds:
    model: deepseek-v4-pro
    provider: custom
    base_url: "http://127.0.0.1:39319/v1"
    api_key: "同上"
  wb-kimi:
    model: kimi-k3-1
    provider: custom
    base_url: "http://127.0.0.1:39319/v1"
    api_key: "同上"
```

然后重启 Hermes,在 CLI/桌面 App 里:

```
/model wb-glm        ← 切到 WorkBuddy 的 GLM-5.3
/model wb-ds         ← 切到 DeepSeek-V4-Pro
/model wb-kimi       ← 切到 Kimi-K3.1
```

`/model wb-glm --global` 可设为默认模型。

### 4. 切换账号 / 签到 / 查额度

优先用管理页(`http://127.0.0.1:39320`):切账号、开自动签到、看额度,点按钮即可。
命令行备用:

```
node switch-account.mjs cn            列出账号,← 指向当前
node switch-account.mjs cn a1b2...    切换到某个账号
```

启动时窗口会打印各账号剩余额度(credits)。

## 可用模型(以启动时实际拉取的目录为准)

`glm-5.3` · `glm-5.3-flash` · `glm-5.2` · `deepseek-v4-pro` · `deepseek-v4.1-flash` ·
`kimi-k3-1` · `kimi-k2.8-preview` · `kimi-k2.7` · `hy3` · `hy3-x` · `hy4-preview` ·
`minimax-m3` · `glm-5v-turbo`(图像) · `auto`

## 文件说明

| 文件 | 作用 |
|---|---|
| `1-登录.bat` | 发起账号登录(= `node login-driver.mjs cn`) |
| `2-启动.bat` | 启动本地 OpenAI 兼容接口(= `node shim-runner.mjs`) |
| `login-driver.mjs` | 设备授权登录驱动:打印链接 → 你浏览器登录 → 存凭证 |
| `shim-runner.mjs` | 启动 OpenAI 接口 + 管理页,写连接信息,跑自动签到 |
| `admin-page.html` | 管理页界面(127.0.0.1:39320) |
| `switch-account.mjs` | 列出/切换多账号 |
| `lib\` | 连接器核心(上游协议适配、token 自动续期、流式转标准) |
| `data\` | 凭证与状态(自动创建,含登录 token,**别外传**) |

## 注意

- token 自动续期:登录一次约管一个月,过期前自动刷新。
- WorkBuddy 国际版账号:把 `cn` 换成 `global`(如 `node login-driver.mjs global`),
  启动时用 `node shim-runner.mjs global`。
- 凭证文件在 `data\` 下,只在你本机;泄露等于交出账号,别打包分享。
- 多账号轮流用额度可能违反 WorkBuddy 服务条款,有封号风险,自己权衡。
- WorkBuddy 官方客户端更新协议后,连接器可能需要跟进——报错时更新本包
  (重跑 git pull 或重新下载)。
