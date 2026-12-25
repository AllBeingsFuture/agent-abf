# abf 移动中转部署

单实例服务仅在进程内保存在线房间，不保存消息或离线指令。以下命令从仓库根目录开始。需要 Node.js 24。公网入口需有自己的域名和受信任的 HTTPS 证书。

## 首次启动

```sh
cd relay-server
umask 077
test -e .env || node -e 'const fs=require("node:fs"); fs.writeFileSync(".env", fs.readFileSync("config.env.example","utf8").replace("HOST_TOKEN=", "HOST_TOKEN="+require("node:crypto").randomBytes(32).toString("base64url")), {flag:"wx",mode:0o600})'
npm ci
npm test
node --env-file=.env build/main.js
```

另开终端运行 `curl -fsS http://127.0.0.1:8787/healthz`，预期为 `{"ok":true}`。服务默认只监听本机。模板中的注册令牌留空，需至少 32 个随机字节的无填充 Base64URL 编码。只将本机私有 `.env` 里的令牌填入 Mac 设置。不要将它发给手机，也不要放在 URL、日志或镜像里。

使用 Docker Compose 时在同目录准备同一份 `.env`，保留端口 8787，执行 `docker compose up -d --build`。容器内监听所有网卡，宿主只发布到回环。更新后用相同命令重建，用 `docker compose down` 停止。

## HTTPS 与容量

将 `nginx.conf.example` 放入 nginx 的 http 配置中，替换域名和证书路径，运行 `nginx -t` 再加载。仅对外开放 TLS 入口。Mac 使用 `wss://你的域名/v1/relay`。入口直接接受 Upgrade，勿配置重定向或请求头、载荷日志。反代按真实来源限速，服务端按 TCP 对端限速。多个客户端经过同一反代时会共享服务端 IP 限额。服务不信任客户端传来的转发头。

默认最多 100 个房间，每房间只允许一个 Mac 和一个手机。默认帧上限 262144 字节，降低后可能无法传输较长记录。心跳间隔 20 秒，60 秒未响应会清理连接。代理超时需大于清理时间，建议保留默认心跳值。服务端只识别版本、角色、房间和不透明载荷。网络地址、通信时序、长度对中转可见。

## 轮换和重启

使用安全的部署密钥管理工具重新生成 32 字节随机令牌并更新 `.env`，重启 Node 进程或执行 `docker compose up -d --force-recreate`。每台 Mac 更新注册令牌并保存，原手机无需重新扫码。重启会丢弃所有房间，桌面重新注册，手机自动重连。遇到注册认证错误时需先修正 Mac 配置。手机丢失时请在对应 Mac 撤销设备，轮换中转令牌无法替代设备撤销。
