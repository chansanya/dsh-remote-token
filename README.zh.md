# dsh-remote-token

在 **设置 → 远程令牌** 里管理当前的 DeepSeek Harness 网页登录链接与取令牌密钥，列出所有可达地址，并直接在页面上配置 FRP 接入与信任主机，不必手改 YAML。

## 解决什么问题

DSH **每次启动都会重新生成一个 launch token**，并且只通过它自己打开的 URL 交给浏览器。如果你通过 frp、Cloudflare Tunnel 或 nginx 访问，那个 URL 根本到不了你手上，于是即便进程是你自己起的，也登不进去。

`dsh web` 会在终端打印带 token 的地址。**桌面端不会** —— 它直接把 URL 交给浏览器，不留任何可见痕迹。这个插件把链接放到你能复制的地方。

## 安装

从 npm 安装：

```bash
dsh plugin --profile <profile> add dsh-remote-token
```

从 GitHub 安装：

```bash
dsh plugin --profile <profile> add github:chansanya/dsh-remote-token
```

或者用本地目录：

```bash
git clone https://github.com/chansanya/dsh-remote-token.git
dsh plugin --profile <profile> add ./dsh-remote-token
```

插件是纯 JavaScript，没有构建步骤，因此不会触发 pnpm 的构建审批提示。

装完后打开 设置 → 远程令牌。

## 页面包含三个标签页

| 标签页 | 功能 |
|---|---|
| **访问令牌** | 管理远程取令牌密钥（生成 / 复制 / 更换 / 删除），并在下方的 **访问链接** 卡片统一列出所有可达地址：已启用的 FRP TCP / HTTP、自动识别的本机网卡 IPv4（局域网、`100.64.0.0/10` Tailscale 及其他网卡）、其他信任主机和本机回环。设置密钥后自动拼接 `/dsh-remote-token/token?key=...`，支持一键复制。 |
| **FRP 接入** | 不再用 tab 切换，直接拆成 **TCP 代理** 与 **HTTP 代理** 两张独立卡片，填好即自动显示 **已启用** / **未启用** 状态，并分别内联生成访问地址与 `frpc` 配置，底部统一保存。 |
| **信任主机** | 展示实际生效的信任主机列表（FRP 地址自动加入），并可维护局域网/内网等其他信任主机。已移除示例用的反向代理配置折叠卡。 |

在浏览器里打开一次带 token 的登录地址，服务端会签发一个有效期为 `cookieMaxAgeDays`（默认 30 天）的签名 cookie，之后再访问就不需要 token 了。

### 跨站直达（`/dsh-remote-token/enter`）

从另一个域名的管理面板跨站打开 `http://target/?token=...` 时，DSH 原生返回 `303 -> ./`，Chrome 会因跨站重定向链扣留 `SameSite=Strict` Cookie，导致首次打开停在 401 登录页（需要按一次 F5）。

`GET /dsh-remote-token/enter?token=<token>` 通过本机 `node:http` / `node:https`（完整透传 `Host`、`X-Forwarded-Proto`、`User-Agent`、`Cookie`）完成换取后，**原样透传 `Set-Cookie`（不降级 `SameSite=Strict`）** 并返回 `200 OK` + 同源 JS/meta 跳转 `/`——由目标站点自己发起导航，浏览器立刻带上 Cookie，无需手动刷新。

- `GET /dsh-remote-token/token` 的 JSON 响应保留 `url`、`localUrl`、`token`，并新增 `enterUrl`。
- 浏览器直接打开 `GET /dsh-remote-token/token?key=...` 时也会自动经由 `enterUrl` 落地。

### 自动生成 frpc 配置

两张代理卡片会按各自填写的域名与端口分别生成 `frpc` 的 `[[proxies]]` 配置，`localPort` 自动填入 DSH 实际监听端口：

| 卡片 | frpc 类型 | 启用条件与说明 |
|---|---|---|
| **TCP 代理** | `tcp` + `remotePort` | 填写域名与远程端口后自动启用；访问地址带该端口。TLS 需自行在前置网关终止。 |
| **HTTP 代理** | `http` + `customDomains` | 填写域名后自动启用（填写 `vhost` 端口生成完整访问地址）；多个 HTTP 服务共用 frps 的 `vhost_http_port`。 |

两个变体都指向 `127.0.0.1`，因为 DSH 拒绝通配地址绑定。`localPort` 取自当前监听，DSH 换端口重启后需要重新复制配置。

## 令牌是怎么到达页面的

两条互相独立的路径，因为只用一条不够：

1. **首页注入。** Host 每次渲染 `index.html` 时写入 `globalThis.__DSH_REMOTE_ACCESS_LINK__`。没有额外开销，但只在文档加载时执行 —— 而 Electron 窗口可能在插件装好之后再也不会重新加载文档。

2. **按需读取。** `GET /dsh-remote-token/data` 返回同样的内容。设置页在挂载时请求它，因此即使窗口自插件存在之前就一直开着，也能正常显示。

第二条才是桌面端能用的关键：没有它，页面会永远显示「没有拿到令牌」，因为它的文档只渲染过一次。

## 安全

守卫在反向代理后面很关键：**代理是通过 loopback 转发的，所以每个请求的对端地址都是 `127.0.0.1`。** 光靠对端地址或 `Host` 头都不可靠 —— `Host` 是可以伪造的。所以设置类路由靠 DSH 会话来鉴权，取令牌路由靠密钥。

| 路由 | 守卫 | 谁能访问 |
|---|---|---|
| `GET /dsh-remote-token/data` | DSH 会话（Host/Origin 栅栏 + 签名 cookie） | 任何已登录会话，本机或代理均可 |
| `POST /dsh-remote-token/save` | DSH 会话 | 任何已登录会话 |
| `POST /dsh-remote-token/key` | DSH 会话 | 任何已登录会话 |
| `GET /dsh-remote-token/token` | 取令牌密钥 | 任何持有密钥的人（JSON 返回 `url`、`enterUrl`、`localUrl`、`token`） |
| `GET /dsh-remote-token/enter` | 当前进程 launch token | 任何持有有效 `token` 的人（由本机 DSH 原生校验，不暴露永久密钥） |

三个设置类路由都按会话鉴权。`key` 以前还要求本机 Host，结果只挡住了经代理访问的运维 —— `data` 本来就会把同一个密钥返回给那个会话。

其他性质：

- 启动令牌从不落盘，只存在于进程内存，重启即变。
- 取令牌密钥存在 credentials 里，常量时间比较，不记录值 —— 只记录用了哪个通道。
- 支持 `?key=`，这样地址栏也能用；普通导航会直接跳转到登录地址，而不是打印 JSON。

> **这个页面会交出一个凭证。** 任何能登录 DSH 的人都能读到登录链接，而取令牌密钥单独就能授予同等访问。请把 DSH 监听绑在 `127.0.0.1` 并在前面终结 TLS，绝不直接暴露监听端口。

## 配合反向代理使用

```bash
# 一条命令同时公布公网地址并信任该 authority：
dsh web --port 3080 --host 127.0.0.1 \
  --public-url https://dsh.example.com/ \
  --trusted-host dsh.example.com
```

或者在本设置页里填同样两个值。

然后把隧道指向 `127.0.0.1:3080`：

```ini
# frp
[dsh]
type = tcp
local_ip = 127.0.0.1
local_port = 3080
remote_port = 3080
```

TLS 在外层终止（nginx、Caddy、Cloudflare）—— 绝不要把明文 HTTP 直接暴露到公网。

## 部署到服务器（Linux、容器）

插件没有任何平台相关代码：路径用 `node:path`，主目录用 `node:os`，也不会去拉起任何桌面程序。部署时仍有几点需要注意。

**绑定地址。** DSH 拒绝通配地址，所以 `--host 0.0.0.0` 会直接报错，这是有意为之。保持在 `127.0.0.1`，让隧道来连：

```bash
# 在机器上，frp / cloudflared / nginx 前面：
dsh web --port 3080 --host 127.0.0.1 --no-open \
  --public-url https://dsh.example.com/ \
  --trusted-host dsh.example.com
```

容器里也是同样的做法：用 `-p 3080:3080` 把端口映射出来，隧道连映射后的端口即可。

**主目录。** `DSH_HOME` 决定 profile 和凭证的位置，不设则用 `~/.dsh`。以服务账号运行时要显式指定：

```bash
DSH_HOME=/srv/dsh dsh web --port 3080 --host 127.0.0.1 --no-open
```

**凭证。** 取令牌密钥通过 DSH 的 credentials 服务写入，文件权限由它管理 —— 插件本身不直接写密钥文件。请确保 `$DSH_HOME` 只有服务用户可读：

```bash
chmod 700 "$DSH_HOME"
```

**Node 版本。** `engines` 要求 Node **20+**，插件没有使用更新的语法。

**不需要图形界面。** 插件里没有任何打开文件管理器的操作，无头服务器可以正常使用。

## 配置项

可选，写在 bundle 的 `cordis.patch.yml` 里：

```yaml
- insert:
    - id: dsh-remote-token
      name: 'dsh-remote-token'
      config:
        publicAddress: dsh.example.com:7000
```

| 键 | 默认值 | 含义 |
|---|---|---|
| `publicAddress` | `''` | 初始公网地址（主机加可选端口），之后由设置页修改。 |

1.1 之前的安装把这个键存为 `publicHost`；读取时两者都认，保存后会改写为 `publicAddress`。

## 诊断

追踪默认关闭。要查明链接为什么没出现，这样启动：

```bash
DSH_REMOTE_TOKEN_TRACE=1 dsh web
```

日志追加到 `$DSH_HOME/dsh-remote-token.trace.log`。一次成功的渲染会写入：

```
tap head=yes origin=http://127.0.0.1:3080 token=ok rowAt=61
```

`token=MISSING` 表示 Host 读不到 launch token；完全没有 `tap` 行表示文档从未渲染过 —— 这是桌面端最常见的原因。

除此之外不写任何文件：链接只出现在设置页。

## 兼容性

需要 DSH `>=0.2.0-rc.1`。插件用到 `connection.authenticatedUrl()`、`webServer.tapIndex()`、`webServer.register()`，这三个都在运行时做了存在性检查，缺失时降级而不是抛错。

## 许可证

MIT
