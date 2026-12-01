# Changelog

## 1.3.5

### The settings page is reorganised into three tabs

The single long column mixed three separate concerns — the lookup key, the
tunnel, and the trust fence — so each now has its own tab.

| Tab | Holds |
|---|---|
| **访问令牌** | the key that guards remote lookup, with generate / copy / replace / delete |
| **FRP 接入** | transport choice, domain and ports, the generated `frpc` stanza |
| **信任主机** | the hosts in force, plus Caddy and nginx examples (collapsed) |

### frp: the transport decides the fields

TCP and HTTP are not interchangeable, and one address field could not express
both:

| Transport | Port | Why |
|---|---|---|
| **TCP** | its own `remotePort` on frps | the visitor's URL carries it — `http://dsh.example.com:9568/` |
| **HTTP** | frps' shared `vhost_http_port` | services are told apart by domain alone — `http://frp.example.com:9521/` |

The form leads with the choice and shows the matching fields. Both ports are
stored, and **both authorities go into the fence**, so switching transports
never silently revokes access over the other one.

### The access URL carries the token

A copy-ready address without the token opens a 401, so it was not actually
copy-ready. The frp tab now shows the login URL beside the fields that build it,
with `?token=` appended. The URL is no longer repeated on the token tab.

### The fence shows what is in force

The trust tab opens with the authorities actually configured, including the one
the frp tab adds automatically. Extra hosts (a LAN name, an internal domain) are
entered one per line and merged with the derived authority.

### Ports are validated

A value outside 1–65535 used to be concatenated into the authority, producing a
profile the fence refused to load — one bad keystroke from a broken install.

### Proxy examples are collapsed

Caddy and nginx reference material sat open above the fence, pushing the thing
that matters off screen. It is now one card, collapsed by default, with Caddy
and nginx switched by tabs.

## 1.1.2

### The frp tab asks for the transport first

TCP gives the proxy its own port, so the address carries it
(`http://dsh.example.com:9568/`), while HTTP shares frps' single vhost port and
separates services by domain alone (`http://frp.example.com:9521/`).

## 1.0.0

First public release.
