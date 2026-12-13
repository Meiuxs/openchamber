# 内网系统接入：SSO 认证扩展说明

面向需要接入企业 SSO 的内网系统。除了静态凭据（Bearer、Cookie、`Basic`、`PRIVATE-TOKEN`），`corpctl` 支持两种**登录式**认证：

- `login`：把外部登录命令的输出作为凭据；
- `oidc`：内置 OpenID Connect Device Authorization Grant（RFC 8628）。

两者都通过 `corpctl auth login <system>` 触发，凭据只写入当前用户的 OS 凭据库，不进入注册表、命令行或审计事件。

## 一、适用场景

- 目标系统不再接受长期静态 Token，或会话/Token 很短，手工复制 Cookie 不可维护；
- 企业已有统一身份提供方（IdP），希望用服务账号或专用客户端登录；
- 目标系统的登录方式不统一：OIDC、CAS、自研表单登录都要接；
- 需要在不改 `corpctl` 代码的前提下，把某个内部登录脚本接进来。

如果系统支持长期只读 Token，且调用频率低，继续用静态 Bearer/Cookie 更简单（见 `内网系统接入-Cookie认证接入说明.md`）。

## 二、三种接入方式对比

| 方式 | 注册表 `auth` | 凭据如何获得 | 是否续期 | 适用情况 |
|---|---|---|---|---|
| 静态 Cookie / Bearer | `auto`、`keychain`、`env`，配合 `scheme`/`header` | 人工 `corpctl auth set` 或受控环境变量 | 无，失效后重新 `auth set` | 长期 Token、低频调用、临时排障 |
| `login` 命令包装 | `{"type":"login","login":{"command":"..."}}` | `corpctl auth login` 执行一次命令，取 stdout | 默认无，失效后重新 `auth login`；开启 `renewOnUnauthorized` 后遇 401 重跑命令并重试一次（`create`、403 不重试） | CAS、自研表单登录、内部 Token 服务、已有登录脚本 |
| 内置 `oidc` | `{"type":"oidc","oidc":{...}}` | `corpctl auth login` 走设备码流程 | 自动刷新；读/改/删/健康检查遇 401 刷新并重试一次（`create` 不重试） | IdP 支持 OIDC 发现与设备授权 |

选择顺序建议：

1. 目标能作为 OIDC 客户端接入 → 用 `oidc`；
2. 不能走 OIDC，但能提供一个“打印凭据”的登录脚本 → 用 `login`；
3. 两者都不行，且系统支持长期凭据 → 用静态 Cookie/Bearer。

## 三、内置 OIDC：注册与登录

### 3.1 注册表示例

```json
{
  "id": "cmdb",
  "name": "CMDB",
  "mode": "http",
  "baseUrl": "https://cmdb.corp.example/api",
  "owner": "平台组",
  "status": "pilot",
  "risk": "medium",
  "scopes": ["read:asset"],
  "auth": {
    "type": "oidc",
    "oidc": {
      "issuer": "https://sso.corp.example",
      "clientId": "corpctl-cli",
      "scopes": ["openid", "profile"],
      "audience": "https://cmdb.corp.example/api"
    }
  },
  "resources": {
    "asset": {
      "path": "/assets",
      "itemPath": "/assets/{id}",
      "itemsField": "data.items",
      "idField": "id",
      "scope": "read:asset",
      "readOnly": true
    }
  }
}
```

字段说明：

| 字段 | 必填 | 说明 |
|---|---|---|
| `issuer` | 条件 | IdP 基地址；通过 `{issuer}/.well-known/openid-configuration` 发现端点。省略时必须同时给出两个显式端点。 |
| `clientId` | 是 | 允许设备授权的公共客户端 ID，不是密钥。 |
| `scopes` | 否 | 建议最少为 `["openid","profile"]`；API 需要额外 scope 时再追加。 |
| `audience` | 否 | IdP 要求时传入，例如目标 API 的标识。 |
| `deviceAuthorizationEndpoint` | 条件 | 覆盖发现结果；省略 `issuer` 时必须与 `tokenEndpoint` 一起提供。 |
| `tokenEndpoint` | 条件 | 覆盖发现结果；省略 `issuer` 时必须与 `deviceAuthorizationEndpoint` 一起提供。 |

`issuer` 与两个端点遵循与 `baseUrl` 相同的 URL 策略：必须是绝对 HTTP(S) 地址、不得内嵌账号密码或带查询串/片段；默认要求 HTTPS，HTTP 仅在系统设置 `allowInsecure: true` 时允许；回环与链路本地地址仅在 `allowLoopback: true` 时允许。发现结果中的端点同样受此策略约束，且发现文档中的 `issuer` 必须与配置一致。所有 OIDC 请求（发现、设备授权、令牌）都不跟随重定向，`3xx` 按上游错误（退出 5）处理，避免表单中的 device code 或 refresh token 被转发到其它主机。`auth.env`、`auth.command`、`auth.args` 在 `oidc`/`login` 系统上会被拒绝，避免静态凭据配置被静默忽略。

前置条件：

- IdP 上的客户端已启用 Device Authorization Grant（`urn:ietf:params:oauth:grant-type:device_code`）；
- 设备流不需要回调地址，也不需要把 `client_secret` 写进注册表；
- `baseUrl` 必须是 HTTPS，且保持 `/api` 之类的基础路径。

### 3.2 登录操作步骤

`corpctl init --template sso` 会写入一份包含完整 OIDC 与 `login` 命令示例的注册表，可在此基础上改成实际 IdP 与系统地址。

```bash
corpctl health                 # 先做本地自检，不访问上游
corpctl auth probe cmdb        # 只做发现与端点校验，不登录
corpctl auth login cmdb        # 设备码登录；--open 可让 CLI 直接打开浏览器
```

`auth probe` 默认只访问 `{issuer}/.well-known/openid-configuration`，返回设备授权端点与令牌端点；若注册表已显式配置 `deviceAuthorizationEndpoint` 与 `tokenEndpoint`，它直接返回这两个端点，不发任何请求。它不发设备码、不写凭据，适合在写完注册表后第一步验证 IdP 配置。退出 `5` 表示端点不可达或策略不允许；退出 `2` 表示配置不完整或发现文档缺少端点。

`auth login` 会打印 `verification_uri_complete`（IdP 提供时）或 `verification_uri`，以及 `user_code`，形如（实际地址与代码由 IdP 返回）：

```text
corpctl: open https://sso.corp.example/device?user_code=ABCD-EFGH and enter code ABCD-EFGH
```

带上 `--open` 时，CLI 会同时用系统默认浏览器打开该地址。地址必须是 HTTP(S)，并遵守系统的 `allowInsecure`/`allowLoopback` 策略；不符合时退出 `5`，不会打开浏览器。

`auth login` 是人工步骤：命令会阻塞到浏览器批准或设备码过期。Agent 不要代替用户执行，应把打印出的地址与代码交给用户完成。

操作：

1. 在浏览器打开 `verification_uri`（如果输出里带 `verification_uri_complete`，可直接打开该完整链接）；
2. 按提示输入 `user_code`；
3. 用获授权的账号完成登录及 MFA；
4. 保持终端运行，`corpctl` 会自动轮询，批准成功后把 access token、refresh token 与过期时间写入 OS 凭据库。

设备码有有效期；被拒绝（`access_denied`）或过期（`expired_token`）时命令退出 **3**，重新执行 `corpctl auth login cmdb` 即可。

确认状态（只报告来源与过期时间，不回显 Token）：

```bash
corpctl auth status cmdb
corpctl cmdb health
corpctl cmdb asset list --limit 5
```

## 四、令牌存储与续期

- 每个系统在 OS 凭据库中占一条记录（Windows DPAPI / macOS Keychain / Linux Secret Service），内容包含 access token、refresh token 与过期时间；不会写入注册表、`.env`、审计或日志。
- 每次请求前检查有效期；临近过期或已过期时，用 refresh token 自动续期，并保存新的 access token 与过期时间。
- 如果 IdP 在续期时返回新的 refresh token，会覆盖保存；未返回时沿用原值。
- `corpctl auth status <system>` 可查看来源与过期时间；`corpctl auth delete <system>` 删除整条记录，之后需要重新 `auth login`。
- refresh token 失效、被撤销或缺失（IdP 返回 `invalid_grant`）时，命令退出 **3**，需要重新登录。
- IdP 返回 `5xx`、网络超时或发现端点不可达时，退出 **5**（可重试），不会误导用户重新登录；退出码按失败原因区分。
- IdP 返回的 `token_type` 不是 `Bearer`（例如 `MAC`、`DPoP`）时，命令退出 **5** 并给出明确错误，不会把非 Bearer 令牌硬当作 Bearer 发送。
- 多个 `corpctl` 进程同时续期时，若 IdP 轮换了 refresh token，后到进程会重新读取凭据库；若其中已是新的 refresh token，则用它再试一次，避免误报登录失效。

## 五、401 重试与续期语义

自动重试**有且仅有一次**，触发条件只有 `401`：

1. 上游返回 `401`；
2. `corpctl` 续期一次：`oidc` 用 refresh token 换新 access token；`login` 在注册表开启 `renewOnUnauthorized: true` 时重跑登录命令；
3. 用新凭据重发原请求一次；
4. 若仍为 `401`，或续期被拒绝，退出 **3**，不再重试。

注意：

- `create`（`POST`）**不会**自动重试：上游可能已落库但返回了 `401`，重发会产生重复记录。此时命令退出 **3**，应先人工确认是否已创建，再决定是否重试；
- `403` 表示已认证但无权限（scope、角色或资源权限不足），不会触发续期重试；
- `oidc` 默认自动续期；`login` 默认不续期，`401` 直接退出 **3**，需要重新 `auth login`；
- `login` 的续期必须显式开启 `"renewOnUnauthorized": true`（见 6.4）。保持默认关闭是有意的：helper 可能弹交互、耗时较长或触发账号风控，只应由确认过脚本可无人值守重跑的系统开启；
- 续期只有一次，不循环：刷新被 IdP 拒绝（如 `invalid_grant`）或重登命令失败退出 **3**；刷新遇到网络错误、`5xx` 或发现端点问题退出 **5**，稍后可重试。下一次调用仍用旧凭据，直到显式 `auth login`；
- Agent 侧不要自行循环重试 `401`，否则可能放大失败或触发账号风控。

## 六、用 `login` 包装其它 SSO 类型

`login` 的核心契约只有一条：**命令成功退出时，stdout 就是凭据**。命令不经过 shell 执行，stderr 不参与取凭据。

### 6.1 CAS

内置不实现 CAS 协议。若 CAS 提供程序化登录接口（例如 REST 登录取 TGT、再换 service ticket 并校验），可写一个包装脚本：

```json
{
  "type": "login",
  "login": {
    "command": "/opt/corpctl/bin/cas-login",
    "args": ["--system", "cmdb"],
    "timeoutMs": 120000
  },
  "scheme": "Cookie"
}
```

脚本职责：

- 从 OS 凭据库或受控环境变量读取服务账号口令，不把口令写进 `args`；
- 完成 CAS 登录与 ticket 校验；
- 若最终拿到会话 Cookie，打印完整 Cookie 字符串，并配置 `scheme: "Cookie"`；
- 若拿到 Bearer Token，打印 Token，保持默认 `Bearer`；
- 诊断信息写 stderr，stdout 只保留凭据。

如果 CAS 只支持浏览器重定向、无法程序化取 ticket，则不在当前支持范围内，见第九节。

### 6.2 自研表单登录

适合“用户名口令 + 表单提交 + 会话 Cookie”的系统：

```json
{
  "type": "login",
  "login": {
    "command": "/opt/corpctl/bin/form-login",
    "args": ["--system", "cmdb"]
  },
  "scheme": "Cookie"
}
```

脚本需要在内部处理：

- 登录页 CSRF Token 的提取与回填；
- 表单字段名与额外参数；
- 从 `Set-Cookie` 中挑出业务必需的最小 Cookie 集合；
- 口令来自 OS 凭据库或环境变量，不从注册表读取。

若登录过程包含短信、扫码、推送确认这类人工 MFA，不能可靠自动化，应改用 OIDC 设备流或人工维护会话。TOTP 可以自动化：脚本用账号的 base32 密钥自行算码，做法见 6.4 与 GitLab 案例。

### 6.3 OIDC 但需要自定义流程

优先用内置 `oidc`。只有在 IdP 要求额外参数、特殊请求头或非标准设备授权时，才用 `login` 包装一个自实现的设备流脚本；这样做会失去内置的设备码流程与刷新逻辑，需要脚本自行处理。脚本若能无人值守重跑，可以开启 `renewOnUnauthorized` 补回 401 重试（见 6.4）。

### 6.4 让 `login` 脚本自动续期

默认情况下 `login` 凭据过期只能人工重新执行 `corpctl auth login`。若脚本不弹交互、能无人值守地重跑，可以在注册表里显式开启 401 自动续期：

```json
{
  "type": "login",
  "scheme": "Cookie",
  "login": {
    "command": "node",
    "args": ["/opt/corpctl/gitlab-cookie-login.mjs"],
    "timeoutMs": 60000,
    "renewOnUnauthorized": true
  }
}
```

开启后，读、改、删和 `health` 遇到 `401` 时：重跑一次登录命令 → 新凭据写回 OS 凭据库 → 重发原请求一次。`create` 与 `403` 不触发，语义与 OIDC 一致（第五节）。

开启前确认三件事：

1. 脚本只从环境变量或密码文件取口令，不读取终端；
2. 账号的 MFA 是 TOTP，且脚本能凭 base32 密钥自行算码；短信、扫码、推送确认做不到无人值守；
3. 接受在这台机器上长期保存口令（和 TOTP 密钥）。做不到就改用 Personal Access Token。

完整可运行例子见 `内网系统接入-GitLab用户名密码登录案例.md`：登录脚本、TOTP、401 自动重登和定时保活都在里面。

## 七、失败排查

| 现象 | 可能原因 | 处理 |
|---|---|---|
| `auth probe` 退出 5 | `issuer` 或端点不可达、证书链不受信、网络策略拦截 | 核对 `issuer`、信任链与网络放通；这条路径确实发起了请求 |
| `auth probe` 退出 2 | `oidc` 配置不完整、发现文档缺少端点，或端点 URL 不符合策略 | 按提示修正注册表字段；显式端点配置下 probe 不发请求，`ok:true` 不代表 IdP 可达 |
| `auth login` 退出 2，提示配置无效 | `login.command` 为空，或 `oidc.clientId` 缺失，或缺 `issuer` 且端点不全 | 修正注册表对应字段 |
| `auth login` 退出 3，`Login command failed` | 命令路径错误、脚本非零退出、超时 | 手工执行同一命令，检查路径、权限与 `timeoutMs` |
| `auth login` 退出 3，`Login command returned no credential` | 脚本 stdout 为空，或把凭据写到了 stderr | 让脚本只把凭据写到 stdout |
| 设备授权返回 HTTP 4xx | 客户端未启用设备流、`clientId` 错误、scope/audience 不被接受 | 在 IdP 侧核对客户端配置与 scope |
| 一直等待直到超时 | 浏览器未批准、账号不对、设备码已过期 | 重新 `auth login`，用获授权账号尽快完成 |
| 退出 3，`Device authorization was denied` | 用户在浏览器拒绝授权 | 重新登录并批准 |
| 退出 3，`Device authorization expired` | 设备码过期 | 重新 `auth login` |
| `auth status` 显示无凭据 | 登录未完成，或凭据库写入失败 | 重新登录；检查当前用户凭据库权限 |
| 登录成功后请求仍 401 | audience/scope 不匹配、时钟偏差、refresh 已失效 | 查看 `auth status` 的过期时间，必要时重新登录 |
| 请求 403 | 已认证但无权限 | 检查系统 `scopes`、资源 `scope` 与服务账号角色 |
| 刷新后仍 401 | refresh token 被撤销或过期 | 重新 `auth login` |
| 开了 `renewOnUnauthorized` 仍退 3 | 重登本身失败：口令变更、TOTP 密钥错、账号被锁或网络不通 | 单独运行登录命令看 stderr；修好后执行一次 `auth login` |
| `login` 系统 401 没有自动重登 | 注册表未开 `renewOnUnauthorized`，或该请求是 `create` | 确认 `auth.login.renewOnUnauthorized` 为 `true`；`create` 设计上不重试 |
| 发现端点失败（退出 5） | `issuer` 不可达、证书链不受信、网络策略拦截 | 核对 `issuer`、系统信任链与网络放通 |
| Cookie 系统请求带上了错误头 | `scheme` 与实际凭据类型不匹配 | Cookie 用 `scheme: "Cookie"`，Token 用默认 `Bearer` |

## 八、安全注意

- **专用身份**：使用专用服务账号或专用 OIDC 客户端，避免绑定个人账号；个人离职、改密或 MFA 变更会导致接入失效。
- **最小权限**：只申请业务必需的 scope，试运行期保持 `readOnly: true`；OIDC 的 `audience` 限定到目标 API。
- **不要把 Token 写进注册表**：注册表只放 `issuer`、`clientId`、`command` 等非机密配置；Token、refresh token、Cookie、口令一律只进 OS 凭据库。
- **不要把机密放进 `args`**：`auth.login.args` 会出现在注册表和进程列表中，只能放非敏感参数；口令由脚本从凭据库或环境变量读取。
- **helper 输出纪律**：stdout 只输出凭据，stderr 输出诊断；不要回显整个请求或响应。
- **日志与工单**：不要在聊天、工单、提交、URL、错误报告中粘贴 Token、Cookie、设备码或完整认证头；`corpctl` 的审计、dry-run 与错误信息会脱敏，但不能替代源头保密。
- **轮换**：怀疑泄露时执行 `corpctl auth delete <system>`，再重新 `auth login`；必要时在 IdP 侧撤销 refresh token 或会话。
- **审计**：登录式认证的审计事件只记录认证方式与操作元数据，不记录 Token 值。

## 九、明确不支持的部分

当前版本的 `corpctl` **不提供**以下能力：

- **SAML 浏览器流**：不解析 SAML Response/Assertion，也不处理浏览器重定向回调；
- **验证码**：图形验证码、滑块、行为验证等无法自动绕过；
- **扫码登录**：依赖手机 App 扫码确认的登录方式；
- **浏览器自动化**：不内置 Playwright 等无头浏览器来驱动登录页；
- **OIDC 授权码 + 本地回调**：内置只实现 RFC 8628 设备授权流，不启动本地 HTTP 回调服务器；
- **静态 Cookie 的自动 CSRF**：`scheme: "Cookie"` 只发送一个认证头，写接口若强制 `X-CSRF-Token`，需网关注入或继续只读。

若目标系统只支持上述方式，请与平台组评估网关注入、人工会话维护或扩展 `corpctl`，不要尝试用脚本绕过验证码或 MFA。

## 十、与 Skill / 参考文档的关系

- Agent 接入时使用 `intranet-system-access` Skill，命令契约、退出码与安全约束以其为准；
- 注册表字段的完整定义与校验规则见 `.agents/skills/intranet-system-access/references/registry-contract.md`；
- 需要可直接改用的样例时，运行 `corpctl init --template sso`，或查看 `templates/corpctl.registry.sso.example.json`；
- 本文面向**人**，用于首次接入、选择认证方式与排障；
- 静态 Cookie 的细节见 `内网系统接入-Cookie认证接入说明.md`。
