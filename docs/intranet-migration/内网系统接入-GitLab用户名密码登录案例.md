# 内网系统接入案例：GitLab 用户名密码登录换 Cookie

以自建 GitLab 为例，把"账号 + 密码 → 会话 Cookie"这条路走完整：登录脚本、注册表、验证、排障和限制。命令和脚本都已随 `@openchamber/corpctl` 包提供，照着改地址和账号即可用。

GitLab 的 API v4 接受 `_gitlab_session` Cookie 作为认证方式（GitLab 官方 API 认证文档列出的方式之一），所以拿到会话 Cookie 后，`corpctl` 可以直接读 `/api/v4` 下的资源。

## 一、这条链路怎么走

```
corpctl auth login gitlab
   │  按注册表执行 login 命令（不经过 shell）
   ▼
gitlab-cookie-login.mjs
   │  1. GET  /users/sign_in      取 CSRF token 和初始 _gitlab_session
   │  2. POST /users/sign_in      表单：authenticity_token + user[login] + user[password]
   │  3. 302 + Set-Cookie         登录成功，会话 Cookie 被轮换
   │  4. 需要 2FA 时再 POST 一次 user[otp_attempt]
   ▼
stdout 只输出 Cookie 头（_gitlab_session=...）
   ▼
corpctl 存入当前用户 OS 凭据库（DPAPI / Keychain / Secret Service）
   ▼
后续请求带 Cookie: _gitlab_session=...  →  https://gitlab.corp.example/api/v4/...
```

`corpctl` 不解析 HTML、不保存密码，也不参与登录页的任何跳转；这些都在脚本里，登录失败时脚本以非零退出，`corpctl` 报告 `AUTH_FAILED`（退出 3）。

## 二、先确认 GitLab 的登录方式

在浏览器里打开 `https://gitlab.corp.example/users/sign_in`，确认三件事：

1. 是 GitLab 自己的账号密码表单，不是公司统一 SSO 跳转。如果是 SSO 跳转，走 `oidc` 或 `login` 包装 SSO，不适用本例。
2. 账号有没有强制两步验证。有的话，脚本需要当次的 6 位验证码（见第五节）。
3. 实例地址和 API 根路径。API 一般是 `https://gitlab.corp.example/api/v4`。

## 三、准备登录脚本

脚本在 corpctl 包里：`node_modules/@openchamber/corpctl/examples/gitlab-cookie-login.mjs`。离线包用户从 `docs/intranet-migration/examples/` 取，或直接复制本案例附录的源码。

建议放到一个只有当前用户可读的目录，例如 Windows `C:\corpctl\`、Linux `/opt/corpctl/`，然后确认能执行：

```bash
node C:\corpctl\gitlab-cookie-login.mjs
# 缺环境变量时打印一行说明并退出 2，这是预期结果
```

脚本读取以下环境变量，不读命令行参数：

| 变量 | 必填 | 说明 |
|---|---|---|
| `GITLAB_BASE_URL` | 是 | 实例地址，如 `https://gitlab.corp.example`，不带 `/api/v4` |
| `GITLAB_USERNAME` | 是 | 服务账号登录名 |
| `GITLAB_PASSWORD` | 二选一 | 密码；临时使用 |
| `GITLAB_PASSWORD_FILE` | 二选一 | 存密码的文件，脚本读第一行；文件权限设为仅本人可读 |
| `GITLAB_OTP` | 否 | 账号开启 2FA 时，当次的 6 位验证码（人在场时用） |
| `GITLAB_TOTP_SECRET` | 否 | 2FA 的 base32 TOTP 密钥；脚本自行算码，适合无人值守重登 |

脚本不做证书降级。内网自签证书需要把 CA 加进信任链，启动 `corpctl` 时设置 `NODE_EXTRA_CA_CERTS` 指向 CA 文件：

```powershell
$env:NODE_EXTRA_CA_CERTS = 'C:\corpctl\corp-root-ca.pem'
```

## 四、登记系统

把下面这段加到 `corpctl health` 打印的注册表里，改 `baseUrl` 和脚本路径：

```json
{
  "id": "gitlab",
  "name": "GitLab",
  "mode": "http",
  "baseUrl": "https://gitlab.corp.example/api/v4",
  "auth": {
    "type": "login",
    "scheme": "Cookie",
    "login": {
      "command": "node",
      "args": ["C:\\corpctl\\gitlab-cookie-login.mjs"],
      "timeoutMs": 60000,
      "renewOnUnauthorized": true
    }
  },
  "healthPath": "/user",
  "scopes": ["read:project", "read:merge-request"],
  "readOnlyByDefault": true,
  "resources": {
    "project": {
      "path": "/projects",
      "itemPath": "/projects/{id}",
      "idField": "id",
      "limitParam": "per_page",
      "cursorParam": "page",
      "scope": "read:project",
      "readOnly": true
    },
    "merge-request": {
      "path": "/projects/{project}/merge_requests",
      "itemPath": "/projects/{project}/merge_requests/{id}",
      "idField": "iid",
      "limitParam": "per_page",
      "cursorParam": "page",
      "scope": "read:merge-request",
      "readOnly": true
    }
  }
}
```

字段里几个容易写错的地方：

- `command` 写 `node`，脚本路径放 `args`。`login` 命令不经过 shell，Windows 的 `.mjs` 不能直接执行，必须由 `node` 启动。
- Linux/macOS 把 `args` 改成 `["/opt/corpctl/gitlab-cookie-login.mjs"]`；注册表需按平台各写一份，或用同一路径挂载。
- `healthPath` 是 `/user`，拼在 `baseUrl` 后面就是 `/api/v4/user`；它同时验证网络、Cookie 和账号权限。
- `itemsField` 不填：GitLab 列表接口直接返回数组。
- `limitParam`/`cursorParam` 用 GitLab 的 `per_page`/`page`；分页游标从 `X-Next-Page` 响应头读取。
- 先保持 `readOnly: true`。写操作可能还需要 CSRF 头，见第八节。

本案例的注册表也以模板形式随包提供：`templates/registry.gitlab-cookie.example.json`。

## 五、登录并验证

```bash
# 1. 设置本次会话的账号密码（Windows 用 $env: 前缀）
export GITLAB_BASE_URL='https://gitlab.corp.example'
export GITLAB_USERNAME='svc_corpctl'
export GITLAB_PASSWORD_FILE="$HOME/.config/corpctl/gitlab-password"

# 2. 执行登录，凭据写入 OS 凭据库
corpctl auth login gitlab

# 3. 看来源与可读性，不回显 Cookie
corpctl auth status gitlab

# 4. 上游连通 + 权限
corpctl gitlab health

# 5. 读一页项目
corpctl gitlab project list --limit 5
corpctl gitlab project get --id 123
```

账号开了 2FA 时，不带验证码的登录会以退出 3 结束。脚本把“缺少验证码”写到 stderr，而 `corpctl` 不显示 helper 的 stderr，需要时单独运行脚本查看。带上当次验证码再登录：

```bash
GITLAB_OTP=123456 corpctl auth login gitlab
```

验证码 30 秒过期，拿到后立刻执行。脚本只在这次登录时使用它，不保存。

跑通之后，`corpctl auth delete gitlab` 可以清掉存储的 Cookie；注册表不用动。

## 六、自动续期与保活

GitLab 的会话有效期在服务端，客户端无法预知。要让 Agent 无人值守地跑，靠两件事：401 时自动重新登录，以及定期主动换一次会话。

### 6.1 401 自动重登

注册表里给 `auth.login` 加 `"renewOnUnauthorized": true`。之后读、改、删和健康检查遇到 **401** 时，`corpctl` 会重跑一次登录脚本，把新 Cookie 存回凭据库，再重试原请求一次。触发条件只有 401：403（权限不足）不重试，`create`（POST）永不重试——上游可能已经写入，重放会重复建单。

重登失败（密码错、2FA 码失效、网络不通）直接退出 3，不会循环重试。下一次调用仍会用旧凭据，直到你重新 `auth login`。

### 6.2 2FA 账号的无人值守

`GITLAB_OTP` 是一次性验证码，写死在环境变量里第二次就失效。无人值守要用 `GITLAB_TOTP_SECRET`：脚本用 RFC 6238 算法自己算当次验证码，每次重登都有效。密钥由 GitLab 账号的 2FA 设置页提供（base32 字符串），保存方式和密码同级。

```powershell
$env:GITLAB_TOTP_SECRET = 'JBSWY3DPEHPK3PXP'   # 示例值，换成账号真实密钥
corpctl auth login gitlab
```

密钥等同于第二因素，泄露就能生成验证码，按密码级别保管。

### 6.3 主动保活

`renewOnUnauthorized` 是坏了才修。会话闲置也会过期，调用间隔长的系统可以在过期前主动换一次：

- Windows 任务计划、Linux cron 每天执行一次 `corpctl auth login gitlab`，账号、密码、TOTP 密钥都从环境或密码文件读取；
- 执行成功会轮换会话并写回凭据库，下一次调用直接用新 Cookie；
- 频率不必很高：GitLab 默认会话有效期以天计，管理员可能改短，先按一天一次跑，观察 `health` 是否还会退 3。

这套组合的代价是机器上长期保存密码和 TOTP 密钥。做不到这一点，或者不接受这种风险，就用 Personal Access Token（第七节）。

## 七、Agent 侧怎么用

首次登录属于人工步骤，Agent 不执行 `auth login`。之后的开销取决于注册表：开了 `renewOnUnauthorized`，Cookie 过期由 `corpctl` 自己重登；没开，会话过期后所有调用退 3，需要人重新登录。

给 Agent 的系统 Skill 只需要写清楚：系统 id 是 `gitlab`，可读 `project` 和 `merge-request`，查询前先 `corpctl gitlab health`；遇到 `AUTH_FAILED`，先看是否配置了自动重登——重登失败时提示用户检查账号密码或 TOTP 密钥，不要自行尝试登录。

## 八、排障

| 现象 | 原因 | 处理 |
|---|---|---|
| `auth login` 退 3，`Login command failed` | 脚本非零退出：缺环境变量、密码错、2FA、网络、证书 | 单独运行脚本看 stderr（`corpctl` 会丢弃 helper 的 stderr）；缺变量时脚本自身退 2 并说明缺哪个 |
| 单独运行脚本报证书错误 | 内网 CA 未进信任链 | 设置 `NODE_EXTRA_CA_CERTS` |
| 脚本报 CSRF token 缺失 | 登录页结构变了，或被前置代理改写 | 用浏览器查看 `/users/sign_in` 的 HTML 是否还有 `authenticity_token` |
| 脚本报被重定向 | 实例接了统一 SSO 或门户 | 改用 `oidc`，或按 SSO 说明用 `login` 包装 |
| 脚本成功但 `gitlab health` 退 3 | Cookie 对 API 无效：账号被禁用、IP 限制、实例不支持会话认证 | 用浏览器登录后访问 `/api/v4/user` 对照；必要时改用 Personal Access Token |
| 调用一段时间后集中退 3，且注册表没开 `renewOnUnauthorized` | 会话过期，没有自动重登 | 重新 `auth login`，或按 6.1 开启自动重登 |
| 开了 `renewOnUnauthorized` 仍退 3 | 重登失败：密码改了、TOTP 密钥错、账号被锁、网络不通 | 单独运行脚本看 stderr；修好后 `auth login` 一次 |
| 每天定时重登后仍偶发退 3 | 服务端会话比定时周期短，或执行任务的账号环境变量缺失 | 缩短定时周期；确认计划任务的用户与变量和手工执行一致 |
| `auth probe gitlab` 显示 `executable: null` | `command` 是 `node`，不是绝对路径，probe 无法预检 | 正常现象；要预检就写 node 的绝对路径 |

## 九、限制与替代

- 脚本依赖 GitLab 登录页的表单结构（`authenticity_token`、`user[login]`、`user[password]`）。GitLab 大版本升级后先跑一次登录验证。
- 写操作可能要求 `X-CSRF-Token`，当前 `corpctl` 只发一个认证头。保持只读，或由网关补头；不要为了让写通过而关掉 CSRF。
- 会话 Cookie 没有刷新机制，只能靠 `renewOnUnauthorized` 或定时重登；重登意味着每次都要保管密码（和 TOTP 密钥）。调用频繁、要求无人值守、又不愿长期存密码的系统，优先用 Personal Access Token（`auth.type: "auto"`，`scheme: "PRIVATE-TOKEN"`），它不会因为一次登录页改版失效。
- 密码走环境变量或密码文件，不放进注册表、`args`、命令行历史。服务账号的密码由密码管理器或运维保管，离职和轮换不影响个人账号。

## 十、附录：脚本源码

随包文件：`tools/corpctl/examples/gitlab-cookie-login.mjs`（npm 安装后在 `node_modules/@openchamber/corpctl/examples/`）。契约只有三条：stdout 输出 Cookie、stderr 输出诊断、非零退出表示失败。

主要分支：

1. `GET /users/sign_in`，取 `authenticity_token` 和初始 Cookie；
2. `POST /users/sign_in`，提交账号密码，跟随 302 判断成功；
3. 页面含 `user[otp_attempt]` 时，用 `GITLAB_OTP`（或由 `GITLAB_TOTP_SECRET` 算出的码）再提交一次；
4. 从 `Set-Cookie` 取 `_gitlab_session`，输出 `_gitlab_session=<值>`。

脚本不写日志、不落盘、不读取密码以外的任何配置。改动它时保持这三条，`corpctl` 不需要任何调整。
