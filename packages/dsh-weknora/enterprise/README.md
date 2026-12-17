# 企业登录对接 WeKnora

员工使用原有企业账号登录 DSH。每次调用知识库工具时，DSH 宿主用当前企业会话向企业身份服务申请一张限定用途的短期票据。WeKnora 验签、映射到已有成员，并用当前部门和角色处理请求。员工无需输入 WeKnora API Key。

## 企业身份服务

在企业身份服务中增加 `POST /api/enterprise/weknora/session`。沿用企业登录服务对 `Authorization: Bearer` 的验证，检查企业会话有效且用户获准使用 DSH。会话验证成功后才调用同目录的 `createWeknoraGrantIssuer`。签发用的 Ed25519 私钥仅部署在身份服务，WeKnora 只需对应的公钥。

```js
import { readFileSync } from 'node:fs'
import { createWeknoraGrantIssuer } from './issue-grant.mjs'

const issue = createWeknoraGrantIssuer({
  issuer: 'https://id.corp.example',
  baseUrl: 'https://kb.corp.example/api/v1',
  enterpriseCode: 'ACME',
  appCode: 'DSH',
  privateKey: readFileSync(process.env.DSH_SIGNING_KEY_FILE),
})

// verifyEnterpriseSession 和 authorizeDshApplication 接入企业现有的鉴权中间件。
app.post('/api/enterprise/weknora/session', verifyEnterpriseSession, authorizeDshApplication, (req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(issue(req.enterpriseSession, req.body))
  } catch {
    res.status(403).json({ error: '此企业会话无法访问目标知识库服务' })
  }
})
```

身份服务的登录接口 `POST /api/enterprise/login` 向 **DSH 宿主** 返回原登录身份及该会话的 `accessToken`。上例的 `req.enterpriseSession` 来自身份服务验证后的会话，包含 `tenant.code`、`appCode`、`user.id` 和毫秒级 Unix 时间 `expiresAt`。其中 `user.id` 应为企业的稳定账号标识。浏览器提交给换票接口的用户名、角色或部门均不参与授权。

DSH 发给换票接口的 JSON 为 `{"audience":"weknora","baseUrl":"https://kb.corp.example/api/v1"}`。接口响应包含 `audience`、`baseUrl`、`enterpriseCode`、`appCode`、`userId`、`accessToken` 和 `expiresAt`。参考签发器生成的票据最长五分钟，并受企业会话剩余时间限制。

## WeKnora

1. 空间所有者在目标空间打开 **设置 → 成员管理 → DSH 企业登录 → 配置连接**，填写签发地址、知识库 API 地址（以 `/api/v1` 结尾）、企业编码、应用编码和 Ed25519 公钥。配套身份服务的公钥取自对应 `issuer` 的配置。所有者可以保存、启用或暂停本空间的连接。系统管理员也可以在 **设置 → 系统设置 → DSH 企业登录** 按空间名称或 ID 管理连接。
2. 在同一空间的 **DSH 企业登录** 页面将企业员工 ID 关联到有效成员并保存，或批量关联已有成员。配套企业后台在 **企业管理 → 员工列表 → 编辑** 中显示「知识库成员映射使用的员工 ID」。暂停连接后，已有票据的后续请求也会被拒绝。
3. 员工登录自己的 DSH，发送「列出我能访问的知识库」。WeKnora 在每次请求中校验票据、关联和成员权限，管理员保存关联或撤销后立即生效。

已有部署也可继续使用 `WEKNORA_DSH_TRUST_FILE`。下面是旧文件把 `employee-42` 映射到工作空间 7 的示例。切换到后台管理前先备好成员清单，在后台建立连接后保存对应的关联。工作空间启用后台管理后，以后台的启停和关联记录为准。

```json
{
  "issuer": "https://id.corp.example",
  "audience": "https://kb.corp.example/api/v1",
  "enterpriseCode": "ACME",
  "appCode": "DSH",
  "publicKeyPem": "-----BEGIN PUBLIC KEY-----\n<Ed25519 公钥>\n-----END PUBLIC KEY-----",
  "users": { "employee-42": { "userId": "<WeKnora 成员 ID>", "tenantId": 7 } }
}
```

票据只适用于 DSH 知识库插件使用的读取、问答和上传接口。用户停用、有效成员资格、角色和部门知识库授权由 WeKnora 在请求时核对。需要调整某个部门能写入哪些库时，在 WeKnora 调整该部门的授权即可。

## DSH 宿主和插件

为员工分发包含企业登录桥接和知识库插件的 DSH。在各自的操作系统账号下启动员工实例，或由企业网关将员工路由到各自的宿主、工作区和 profile。部署方一次设置身份服务来源并启用员工模式，员工首次通过企业身份验证时，宿主会记录其稳定身份。后续登录沿用该身份的工作区。

```sh
export DSH_ENTERPRISE_ORIGINS=https://id.corp.example
export DSH_ENTERPRISE_WEKNORA_PROFILE_MODE=employee
export WEKNORA_AUTH_MODE=enterprise-session
```

让身份服务在验证成功后的登录响应中提供 `weknora: {baseUrl}`。运维也可以通过企业部署配置固定同一 API 地址。插件调用工具时，宿主以当前员工会话换取短期凭据。既有实例可以继续通过 `DSH_ENTERPRISE_WEKNORA_BINDING` 显式指定员工。

## 管理两类地址

WeKnora 地址属于绑定当前用户的授权配置。企业插件市场的目录地址在「插件 → 企业插件市场 → 目录源」中独立设置。市场的读取凭据只用于获取清单。企业签名私钥、身份会话和知识库票据均不放入市场目录或发布的插件包中。
