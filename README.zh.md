# dsh-remote-token

在 **设置 → 远程访问** 里显示当前的 DeepSeek Harness 网页登录链接，并可以直接在页面上配置反向代理所需的公网域名与信任主机，不必手改 YAML。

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

装完后打开 设置 → 远程访问。

## 页面显示什么

- **本机登录地址** —— `http://127.0.0.1:<端口>/?token=<令牌>`，一键复制
- **远程登录地址** —— 用你配置的公网域名拼出
- **令牌** —— 单独列出，方便贴到别的客户端

在浏览器里打开一次地址，服务端会签发一个有效期为 `cookieMaxAgeDays`（默认 30 天）的签名 cookie，之后再访问就不需要 token 了。

### 修改部署配置

同一个页面还能改两个 profile 配置，通过 DSH 的配置编辑器写入，不会破坏你 patch 文件里的其他内容：

| 字段 | 含义 |
|---|---|
| **公网地址** | 浏览器里实际输入的地址，例如 `dsh.example.com:7000` 或 `https://dsh.example.com`。主机加可选端口；带协议前缀也可以，它决定生成的链接用 http 还是 https。 |
| **其他信任主机** | 栅栏额外接受的 authority，每行一个 —— 局域网地址、内网域名、第二个域名。保存时公网地址会自动加入列表。 |

不填额外的没问题；但公网地址必须进栅栏，所以它由插件自动补上。

保存后会重新挂载 `dsh-remote-token` 与 `connection` 两个条目，无需重启进程即可生效。

### 自动生成 frpc 配置

页面会按你选的传输方式生成一段 frpc `[[proxies]]`，其中 `localPort` 自动填入 DSH 实际监听的端口：

| 标签页 | frpc 类型 | 说明 |
|---|---|---|
| **TCP** | `tcp` + `remotePort` | frps 公布一个端口，访问地址带这个端口。TLS 需要自己在前面套。 |
| **HTTP** | `http` + `customDomains` | frps 在 `vhost_http_port` 上按域名路由，多个服务可共用 80。frps 到本机这一段是明文。 |
| **HTTPS** | `https` + `customDomains` | frps 在 `vhost_https_port` 上路由并终结 TLS，证书配在 frps。 |

所有变体都指向 `127.0.0.1`，因为 DSH 拒绝通配地址绑定。`localPort` 取自当前监听，DSH 换端口重启后需要重新复制这段配置。

## 令牌是怎么到达页面的

两条互相独立的路径，因为只用一条不够：

1. **首页注入。** Host 每次渲染 `index.html` 时写入 `globalThis.__DSH_REMOTE_ACCESS_LINK__`。没有额外开销，但只在文档加载时执行 —— 而 Electron 窗口可能在插件装好之后再也不会重新加载文档。

2. **按需读取。** `GET /dsh-remote-token/data` 返回同样的内容。设置页在挂载时请求它，因此即使窗口自插件存在之前就一直开着，也能正常显示。

第二条才是桌面端能用的关键：没有它，页面会永远显示「没有拿到令牌」，因为它的文档只渲染过一次。

## 安全

路由分两级守卫。这个区分在反向代理后面很关键：**代理是通过 loopback 转发的，所以每个请求的对端地址都是 `127.0.0.1`。** 光靠对端地址或 `Host` 头都不可靠 —— `Host` 是可以伪造的。

| 路由 | 守卫 | 谁能访问 |
|---|---|---|
| `GET /dsh-remote-token/data` | DSH 会话（Host/Origin 栅栏 + 签名 cookie） | 任何已登录会话，本机或代理均可 |
| `POST /dsh-remote-token/save` | DSH 会话 | 任何已登录会话 |
| `POST /dsh-remote-token/reveal` | 会话 **且** 本机 Host | 仅本机 |
| `POST /dsh-remote-token/key` | 会话 **且** 本机 Host | 仅本机 |
| `GET /dsh-remote-token/token` | 取令牌密钥 | 任何持有密钥的人 |

两个操作宿主机的路由保持仅本机，因为它们会启动进程、修改凭证 —— 远程访问者不应该能触发这两件事。其余都靠 DSH 已经签发的会话来鉴权，所以经代理访问的人仍能读到自己那条登录链接。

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
