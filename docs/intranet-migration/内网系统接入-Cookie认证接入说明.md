# 内网系统接入：Cookie 认证接入说明

适用于**用会话 Cookie 鉴权**的内网 Web 系统（登录后浏览器携带 `SESSION` / `JSESSIONID` / `csrftoken` 等 Cookie）。`corpctl` 已支持 `Cookie` 认证方案：把完整的 Cookie 字符串存进当前用户的 OS 凭据库，请求时作为 `Cookie` 头发送。

## 一、能力边界（先看这一段）

**支持：**

- 静态会话 Cookie（从浏览器复制，或由脚本登录后取得）作为凭据；
- Cookie 字符串可包含多个键值，如 `SESSION=abc; csrftoken=xyz`，原样发送；
- 凭据存入 Windows DPAPI / macOS Keychain / Linux Secret Service，不落明文、不进 argv、不进审计。

**当前版本不支持：**

- 自动表单登录、验证码、SSO 跳转、Cookie 自动续期；
- 自动获取/刷新 CSRF Token（见第四节）；
- 浏览器自动化（Playwright 等）驱动登录。

如果目标系统会话很短（例如 30 分钟）或写接口强制 CSRF 头，建议优先走网关统一注入，或先与平台组确认是否扩展 `corpctl`。

## 二、第一步：拿到 Cookie

在已登录的浏览器中：

1. 打开目标系统任意页面；
2. `F12` → **Application/应用** → **Cookies** → 选中站点；
3. 复制业务会话所需的键值，拼成 `name=value; name2=value2` 形式。

或者用命令行登录后取响应头：

```bash
# 从密码库取出 svc_corpctl 的密码，粘贴到提示符；不进 shell 历史，也不出现在进程参数里
read -rsp "svc_corpctl password: " PW; echo
curl -i -s -X POST https://cmdb.corp.example/api/login \
  -H 'Content-Type: application/json' \
  --data "{\"username\":\"svc_corpctl\",\"password\":\"$PW\"}" \
  | grep -i '^set-cookie:'
unset PW
```

这里的密码只用于**这一次**登录换取 Cookie。`corpctl` 本身既不接收账号密码，也不对接密码管理器：它的凭据是登录后得到的 Cookie（见第四节），没有“配置密码”这一步。

只保留业务必需的最小 Cookie 集合；不要把浏览器里全部 Cookie（含埋点、灰度标记）整段复制。

## 三、第二步：登记系统

编辑注册表（`corpctl init` 生成的 `registry.json`，或 `CORPCTL_REGISTRY` 指向的文件），新增一个系统：

```json
{
  "id": "cmdb",
  "name": "CMDB",
  "mode": "http",
  "baseUrl": "https://cmdb.corp.example/api",
  "auth": { "type": "auto", "scheme": "Cookie" },
  "owner": "平台组",
  "status": "pilot",
  "risk": "medium",
  "readOnlyByDefault": true,
  "scopes": ["read:asset"],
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

要点：

- `auth.scheme` 写 `"Cookie"`（大小写不敏感，`auth.header` 是等价别名）；
- 先只给读 scope、`readOnly: true`，验证通过后再按需放开写；
- `baseUrl` 必须是 HTTPS；内网自签证书场景需要系统信任链，而不是 `allowInsecure`。

## 四、第三步：写入 Cookie（不进命令行）

```bash
corpctl auth set cmdb
# 回车后光标会停住，这是在等你输入，不是卡死
# 粘贴完整 Cookie 串（如 SESSION=...; csrftoken=...），再按一次回车
```

`auth set` 从标准输入读第一行；终端里只在 stderr 打印一行提示（提示粘贴 Cookie header）。凭据只写入操作系统凭据库，不会出现在命令输出里。凭据太长或不想让它进 shell 历史时，用管道：

```bash
printf '%s\n' "$CMDB_COOKIE" | corpctl auth set cmdb
```

或用受控环境变量（适合 CI/临时排障，不推荐长期使用）：

```bash
export CORPCTL_CMDB_TOKEN='SESSION=abc123; csrftoken=xyz'
```

确认已就绪（只报告来源，不回显值）：

```bash
corpctl auth status cmdb
# {"present":true,"readable":true,"backend":"dpapi","source":"keychain","env":false,"exec":false}
```

## 五、第四步：验证

```bash
corpctl health                    # CLI 与注册表自检，不访问上游
corpctl cmdb health               # 上游连通性与 Cookie 是否有效
corpctl cmdb asset list --limit 5 # 读一页
corpctl cmdb asset get --id A-100 # 读单条
```

预期：

- Cookie 有效 → `{"ok":true,...}`，退出码 0；
- Cookie 失效 → 上游 401/403 → 退出码 **3**（`AUTH_FAILED`），重新执行 `auth set`；
- 404 → 退出码 4；上游 5xx → 退出码 5。

写操作（确认 scope 与 `readOnly: false` 后）：

```bash
corpctl cmdb asset create --data '{"name":"demo"}' --dry-run   # 先预览，不发请求
corpctl cmdb asset create --data '{"name":"demo"}' --confirm   # 再执行
```

## 六、CSRF：写操作可能还需要一个头

不少 Cookie 会话系统（Spring Security `CookieCsrfTokenRepository`、Django `csrftoken`）要求写请求额外带 `X-CSRF-Token`。当前 `corpctl` **只发送一个认证头**，不支持附加静态头或自动提取 CSRF Token。

判断方法：浏览器里写操作成功、用 `curl` 带同样的 `Cookie` 却返回 403 且响应提到 CSRF，即属于此类。

可选方案，按推荐顺序：

1. **网关注入**：由内网网关在转发时补 `X-CSRF-Token`，`corpctl` 只带 Cookie；
2. **只读接入**：先把该系统按只读接入，写操作仍走人工流程；
3. **扩展 corpctl**：增加 `auth.csrf`（从 Cookie 中取 `csrftoken` 并复制到指定头），需要改代码与测试，可另行排期。

## 七、过期、轮换与安全

- **过期**：Cookie 失效后所有调用退 3。重新执行 `corpctl auth set <system>` 即可，无需改注册表。
- **轮换**：建议使用专用服务账号（如 `svc_corpctl`）登录取得会话，避免绑定个人账号；个人账号离职/改密会连带失效。
- **最小权限**：服务账号只授予需要的读 scope；写权限在试运行期保持关闭。
- **不要**把 Cookie 写进注册表、脚本、命令行参数、工单或聊天记录；`corpctl` 的 dry-run、审计、错误信息都会对 Cookie 脱敏，但这不能替代源头保密。
- **审计**：Cookie 方案下审计事件只记录 `authMode`（`keychain`/`env`）与操作元数据，不记录 Cookie 值。

## 八、排障

| 现象 | 可能原因 | 处理 |
|---|---|---|
| 退 3 `AUTH_MISSING` | 未执行 `auth set`，或环境变量名不匹配 | `corpctl auth status <system>` 确认来源 |
| 退 3 `AUTH_FAILED` | Cookie 过期 / 被服务端注销 / 账号无权限 | 重新登录取 Cookie，再 `auth set` |
| 退 3 `AUTH_UNSUPPORTED` | `auth.scheme` 不是 `Cookie`/`Bearer`/`Basic`/`PRIVATE-TOKEN` | 修正注册表 |
| 写操作 403 且提示 CSRF | 缺少 CSRF 头 | 见第六节 |
| 上游返回登录页 HTML | 会话已失效，服务端 200 返回登录页 | 检查 `itemsField` 是否为空并核对 `health` |

## 九、与 Skill 的关系

Agent 侧接入时不必重复本文：`intranet-system-access` Skill 已包含命令契约与安全约束，`references/registry-contract.md` 记录了 `auth.scheme: "Cookie"` 的字段语义。本文用于**人**首次接入与排障。
