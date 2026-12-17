# @wxg-prc-cpg/dsh-weknora

English | [简体中文](./README_CN.md)

[npm](https://www.npmjs.com/package/@wxg-prc-cpg/dsh-weknora)

A [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`) plugin that gives the harness agent
first-class access to a [WeKnora](https://github.com/Tencent/WeKnora) knowledge base: hybrid retrieval, full document
reading, file uploads, and WeKnora's own composed answers with citations.

dsh ships no retrieval, embedding or knowledge-base capability of its own — its search tools (`grep`, `glob`) read the
workspace, and `web_search` reads the internet. This plugin fills that gap with your organization's documents.

## Install

```sh
# From the repository root, build and install the local version with file uploads.
npm --prefix packages/dsh-weknora ci
dsh plugin --profile web add ./packages/dsh-weknora
```

Open **Settings → WeKnora knowledge base** in DSH. Choose **API key**, enter your WeKnora service URL and its key, then save. You can use the service origin or the full `/api/v1` URL. Advanced settings include the workspace ID for platform keys, default knowledge base IDs, and a default agent ID.

Deployments integrated with an enterprise identity provider can select **Enterprise sign-in** to authorize knowledge base calls as the current employee. Settings apply to sessions sharing the current DSH profile. Saved keys can be replaced or cleared. Enter the key for the new service when changing the URL.

Workspace owners register the identity service, enable the connection, and link employees under **Settings → Member management → DSH enterprise sign-in** in their workspace. On a managed employee installation, signing in to DSH supplies the service URL and the employee's short-lived credential. [Enterprise deployment](./enterprise/README.md)

You can also set deployment defaults through environment variables before starting DSH.

```sh
export WEKNORA_BASE_URL=https://weknora.example.com   # or http://localhost:8080
export WEKNORA_API_KEY=sk-...                          # retrieve for reads, ingest for uploads, chat for ask
export WEKNORA_KNOWLEDGE_BASE_IDS=kb-123,kb-456        # optional default scope
export WEKNORA_RESOURCE_URLS=public                    # default; `handle` keeps internal file refs
dsh web
```

For DSH deployments that integrate their enterprise identity provider with WeKnora, select enterprise sessions in the plugin profile or set the environment variable below before starting DSH.

```sh
export WEKNORA_AUTH_MODE=enterprise-session
```

Each tool call asks the Host's `enterpriseWeknora` service for a short-lived WeKnora authorization bound to the active DSH agent. The Host supplies the trusted API root and the user's token. A deployment can optionally set `WEKNORA_BASE_URL` to pin that same API root. Leave `WEKNORA_API_KEY` unset in this mode. A missing or expired enterprise session stops the request, and logout cancels requests in progress. WeKnora checks the current user's knowledge-base grants, write permission and session ownership. The default mode for existing profiles is `api-key`. [Implementing the enterprise identity service](./enterprise/README.md)

For anything beyond that, override the row from your profile's `cordis.patch.yml`
(`$DSH_HOME/profiles/<name>/cordis.patch.yml`):

```yaml
- id: weknora
  config:
    baseUrl: https://weknora.example.com
    apiKey: !!js process.env.WEKNORA_API_KEY
    knowledgeBaseIds:
      - kb-product-docs
    agentId: ''            # a WeKnora custom agent id makes `weknora_ask` use the ReAct pipeline
    maxResults: 8
    maxChunkChars: 1200
    requestTimeoutMs: 30000
    maxUploadBytes: 52428800
    chatTimeoutMs: 300000
    resourceUrls: handle   # default is `public` so cited images are directly loadable; `handle` keeps internal refs
    toolPrefix: weknora    # rename the tools, e.g. to mount two deployments side by side
    tools:
      listKnowledgeBases: true
      search: true
      readDocument: true
      upload: true
      ask: true
```

A patch replaces the row's whole `config`, so restate every field you keep. Invalid configuration fails the plugin load
with a message naming each violation, rather than failing inside the first tool call.

Mounting two deployments is two rows with two prefixes:

```yaml
- insert:
    - id: weknora-internal
      name: "@wxg-prc-cpg/dsh-weknora"
      config: { baseUrl: https://kb.internal.example.com, toolPrefix: internal_kb }
    - id: weknora-public
      name: "@wxg-prc-cpg/dsh-weknora"
      config: { baseUrl: https://kb.public.example.com, toolPrefix: public_kb }
```

## Tools

| Tool | WeKnora endpoint | What the model gets |
|---|---|---|
| `weknora_list_knowledge_bases` | `GET /knowledge-bases` | Knowledge base names and ids, to report what exists or to narrow a later search |
| `weknora_search` | `POST /knowledge-search` + `GET /knowledge/search` | Ranked passages verbatim, each with a `knowledge_id`, score and chunk index, plus any document the query names |
| `weknora_read_document` | `GET /chunks/:knowledge_id` + `GET /knowledge/:id` | One document's passages reassembled in order, led by its title and summary, with paging |
| `weknora_upload` | `POST /knowledge-bases/:id/knowledge/file` (multipart) | Accepted document ID, filename, knowledge base ID and parse status |
| `weknora_ask` | `POST /sessions` (new sessions only), then `POST /knowledge-chat/:id` or `POST /agent-chat/:id` | WeKnora's own answer, its citations, the server-side tools it used, and a resumable `session_id` |

`weknora_search` is the workhorse: it returns the source text for the agent to reason over, which keeps the agent's own
reasoning auditable. It answers two questions the model cannot always tell apart — *where is this discussed* and *where
is the document called X* — by matching passage content and document names in the same call. A query that reads like a
title additionally reports the documents it names, so a document whose wording differs from its own title is still
reachable.

Scope works without configuration. An unscoped call is refused by the retrieval endpoint and answered from nothing by
the RAG one, so when `knowledgeBaseIds` is empty the plugin resolves every knowledge base the credential can see and
uses them. API key mode caches this list per plugin instance. Enterprise mode resolves the list for each call, and filters configured default knowledge bases against the current user's grants.

`weknora_ask` delegates the whole question to WeKnora. Reserve it for broad or synthesis questions spanning many
documents, where retrieving passages yourself would take several rounds — it runs another model server-side, so it is
slow, and it returns a conclusion rather than the evidence behind it. With `agentId` set it leaves the scope alone: a
custom agent resolves its own from its KB selection mode, and ids sent from here would override that.

`weknora_read_document` exists because retrieval returns fragments: once a passage looks right, the agent usually needs
its neighbours. Every search hit carries the `knowledge_id` that call needs, and page 1 leads with the document's title
and WeKnora's generated summary so a long document can be judged without paging through it.

In [Code Mode](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/core/tools/README.md) the same tools
are available as `await tools.weknora_search({ query })`, which is a good fit for multi-hop retrieval: one program can
fan out across ten sub-questions without ten model round trips.

## Permissions and data flow

To upload a chat attachment, attach a file and ask, “Upload the attached `handbook.pdf` to knowledge base `kb-team`.” The tool takes exactly one source: `attachment_name` for a file in the current conversation or `file_path` for a path relative to the active DSH workspace. Set `kb_id` for the destination. You can omit it when exactly one default knowledge base is configured. WeKnora parses the document asynchronously after accepting it.

In API key mode, uploads use the configured API key's `ingest` capability and write access to the destination knowledge base. A user-bound key also follows that user's department and role grants. DSH users sharing a plugin configuration upload with the same key. Set `tools.upload: false` to disable uploads in this profile.
For API keys, listing knowledge bases, searching, and reading documents require only the `retrieve` scope. `weknora_ask` also
requires `chat`. It creates a server-side WeKnora session if no `session_id` is supplied; otherwise it continues the
specified session. This records a chat turn in WeKnora, streams the answer, and returns the session ID for follow-up.

The key is sent as `X-API-Key`. Set `tenantId` as well if you use a platform-scoped key, which needs `X-Tenant-ID` to
select a workspace. Errors are reported with the HTTP status and WeKnora's own reason, never with the key.

Passage content is clipped to `maxChunkChars` before it reaches the model, so one oversized document cannot eat the
context window. The clip is reported to the model (`truncated: true`) instead of silently hiding text.

With the default `resourceUrls: public`, WeKnora rewrites cited `resource://` figures into directly loadable `http(s)`
URLs. Copy those Markdown images into the assistant reply and the dsh web UI will render the picture. A
knowledge-base-restricted API key cannot receive public URLs (WeKnora answers 403); the plugin retries that call in
handle mode and keeps using handles afterwards.

The shipped configuration layer also reads `WEKNORA_RESOURCE_URLS` (`public` or `handle`).

## Configuration reference

| Field | Default | Notes |
|---|---|---|
| `baseUrl` | `http://localhost:8080/api/v1` | `/api/v1` is appended when missing |
| `apiKey` | unset | `X-API-Key`; unset means an unauthenticated deployment |
| `tenantId` | unset | `X-Tenant-ID`, required for platform-scoped keys |
| `knowledgeBaseIds` | `[]` | Default scope when a call names none; empty means every knowledge base the credential can see |
| `agentId` | unset | Sends `weknora_ask` to the ReAct pipeline |
| `maxResults` | `8` | Also the ceiling for `max_results` and for cited references |
| `maxChunkChars` | `1200` | Per-passage character budget |
| `requestTimeoutMs` | `30000` | Timeout in milliseconds for retrieval, document reads, and uploads |
| `maxUploadBytes` | `52428800` (50 MiB) | Maximum file size for an upload. The server also enforces its own limit. |
| `chatTimeoutMs` | `300000` | `weknora_ask`, which waits on WeKnora's own model calls |
| `resourceUrls` | `public` | `public` returns directly loadable file URLs; `handle` keeps internal `resource://` refs. A knowledge-base-restricted API key is retried as `handle`. Override with `WEKNORA_RESOURCE_URLS`. |
| `toolPrefix` | `weknora` | Tool-name prefix, `^[a-z][a-z0-9_]*$` |
| `tools.*` | all `true` | Register fewer tools to spend fewer prompt tokens |

## Development

```sh
npm install
npm test          # builds, then runs the unit and contract tests
npm run typecheck
```

The end-to-end check installs the package into a throwaway dsh profile, boots the headless profile against a mock
WeKnora backend and a deterministic OpenAI-compatible model, and asserts that the harness really called the tools and
answered from what they returned:

```sh
npm run build
node test/e2e/run-in-dsh.mjs                        # installs dsh from npm on first run
DSH_BIN=/path/to/dsh node test/e2e/run-in-dsh.mjs   # or reuse an existing install
```

dsh needs a Node build with zstd support (Node ≥ 22.15 or ≥ 24) for its session persistence, and pnpm ≥ 10 on `PATH`,
because `dsh plugin add` installs into the profile through pnpm and the profile it writes keeps its settings in
`pnpm-workspace.yaml`. The plugin itself runs on Node ≥ 20.11 and needs neither.

`test/fixtures/api-contract.json` records every WeKnora call this plugin makes. `test/contract.test.mjs` asserts the
plugin still emits exactly those calls, and `contract/contract_test.go` asserts WeKnora's real Go request and response
types still accept and serve them — so a rename on either side fails CI instead of a user's agent.

## Compatibility

Uploads were tested on the local DSH `0.2.3-alpha.3` build with a Web session attachment and a headless agent's workspace file. A mock WeKnora server verified the uploaded bytes.

Verified against dsh `0.1.0-rc.8` and WeKnora `0.8.0`. dsh is in developer preview and states that breaking changes
will happen; this package deliberately has **no runtime dependencies** and hands `ctx.tools.register()` a plain object,
so it does not pin any harness package version. If a harness release changes the tool-definition contract, open an issue
against this repository.

## License

MIT, same as WeKnora and dsh.
