# DeepSeek Harness 插件

DeepSeek Harness（dsh）插件通过 REST API 连接已有 WeKnora 部署，支持上传文件、检索原文、读取完整文档和生成带引用的回答。插件源码位于 `packages/dsh-weknora`。

## 安装与连接

```sh
# 从本仓库根目录安装支持上传的版本
npm --prefix packages/dsh-weknora ci
dsh plugin --profile web add ./packages/dsh-weknora

export WEKNORA_BASE_URL=https://weknora.example.com
export WEKNORA_API_KEY='<api-key>'
export WEKNORA_KNOWLEDGE_BASE_IDS=kb-123,kb-456
export WEKNORA_RESOURCE_URLS=public
dsh web
```

插件自身要求 Node ≥20.11。仓库验证的 dsh 运行环境需要带 zstd 的 Node（≥22.15 或 ≥24）和 pnpm ≥10。上传功能已在本地 DSH `0.2.3-alpha.3` 验证，覆盖会话附件和工作区文件。

服务地址可包含 `/api/v1`，未包含时自动补全。API Key 通过 `X-API-Key` 发送，检索需要 `retrieve` 能力，问答需要 `chat`，上传需要 `ingest` 和目标知识库的写入权限。使用平台 Key 时，需配置 `tenantId`，请求将其作为 `X-Tenant-ID` 发送。

## 工具

| 工具 | 用途 |
| --- | --- |
| `weknora_list_knowledge_bases` | 列出可见知识库及 ID |
| `weknora_search` | 混合检索片段，同时匹配文档标题；返回知识 ID、分块序号与得分 |
| `weknora_read_document` | 按文档读取有序正文，首屏含标题/摘要，长文可翻页 |
| `weknora_upload` | 上传一个聊天附件或工作区文件到指定知识库，返回文档 ID 和解析状态 |
| `weknora_ask` | 在 WeKnora 创建或续接会话，返回答案、引用和服务端工具过程 |

在 DSH 对话中附上文件后，可以说「把附件《产品说明.pdf》上传到知识库 kb-product-docs」。上传工具用 `attachment_name` 选择会话附件，或用 `file_path` 选择工作区内的相对路径。通过 `kb_id` 指定一个目标库，只有一个配置的默认库时可以省略。接口接收文件后，解析和索引会在后台继续处理。

`search` 返回检索证据，供 dsh 生成回答；`ask` 在 WeKnora 服务端调用模型并创建会话和消息，适合综合多篇资料。两者均不修改知识库内容。

未指定知识库范围时，插件解析该凭据可见的全部知识库，进程内缓存并供 search/ask 共用。配置 agentId 后 ask 走 Agent 流程，知识范围由该 Agent 在服务端解析。

## Profile 配置

在 `$DSH_HOME/profiles/<name>/cordis.patch.yml` 中设置：

```yaml
- id: weknora
  config:
    baseUrl: https://weknora.example.com
    apiKey: !!js process.env.WEKNORA_API_KEY
    knowledgeBaseIds: [kb-product-docs]
    agentId: ''
    maxResults: 8
    maxChunkChars: 1200
    requestTimeoutMs: 30000
    maxUploadBytes: 52428800
    chatTimeoutMs: 300000
    resourceUrls: public
    toolPrefix: weknora
    tools:
      listKnowledgeBases: true
      search: true
      readDocument: true
      upload: true
      ask: true
```

配置更新会整体替换该行 `config`，应包含需要保留的字段。`tools.*` 默认全部启用。连接多个部署时，分别设置不同的 `toolPrefix`；名称须以小写字母开头，且仅含小写字母、数字和下划线。

## 引用图片与排查

`resourceUrls` 默认为 `public`，请求服务端将资源句柄转换为可加载链接。限定知识库的 API Key 收到 403 时，插件会自动改用 `handle`，并在后续调用中保持该模式。`resource://` 句柄不能直接在浏览器中加载，外链部署要求见[文件访问](../03-features/21-file-access.md)。

| 现象 | 检查 |
| --- | --- |
| 加载阶段配置错误 | 根据逐字段错误修正 baseUrl、参数范围、toolPrefix |
| 检索 401/403 | Key 是否有效、有 retrieve 能力及目标空间/知识库授权 |
| 上传返回 403 | 检查 Key 的 ingest、目标库的可写范围，以及绑定用户的角色和部门权限 |
| ask 被拒绝 | Key 是否另有 chat，平台 Key 是否提供 tenantId |
| 没有图片直链 | 是否为限定知识库 Key，或部署未配置可访问外链 |
| 长问题超时 | 调整 chatTimeoutMs，并检查 WeKnora 模型调用 |

## 实现参考

`packages/dsh-weknora/src/`、`test/fixtures/api-contract.json`、`contract/contract_test.go`。
