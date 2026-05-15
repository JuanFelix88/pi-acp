# ACP-CODEX — Catálogo de Interações Visuais e Casos de Uso

> **Fonte analisada:** `codex-acp` v0.14.0 — adapter Zed/ACP para o Codex (OpenAI)  
> **Linguagem:** Rust · **Protocolo:** Agent Client Protocol (ACP) v1 sobre stdio  
> **Arquivos-chave:** `src/lib.rs`, `src/codex_agent.rs`, `src/thread.rs`

---

## Índice

1. [Visão Geral da Arquitetura](#1-visão-geral-da-arquitetura)
2. [Ciclo de Vida da Sessão](#2-ciclo-de-vida-da-sessão)
3. [Autenticação](#3-autenticação)
4. [Prompt & Conteúdo de Entrada](#4-prompt--conteúdo-de-entrada)
5. [Streaming de Resposta do Agente](#5-streaming-de-resposta-do-agente)
6. [Sistema de Tool Calls](#6-sistema-de-tool-calls)
7. [Sistema de Permissões e Aprovações](#7-sistema-de-permissões-e-aprovações)
8. [Terminal Embarcado (Output de Comandos)](#8-terminal-embarcado-output-de-comandos)
9. [Planos (TODO / Roadmap)](#9-planos-todo--roadmap)
10. [Modos de Sessão (Approval Presets)](#10-modos-de-sessão-approval-presets)
11. [Seleção de Modelo e Reasoning Effort](#11-seleção-de-modelo-e-reasoning-effort)
12. [Slash Commands](#12-slash-commands)
13. [Review Mode (Revisão de Código)](#13-review-mode-revisão-de-código)
14. [Guardian Assessment (Segurança)](#14-guardian-assessment-segurança)
15. [Web Search](#15-web-search)
16. [Image Generation](#16-image-generation)
17. [MCP (Model Context Protocol)](#17-mcp-model-context-protocol)
18. [Diff e Patch Visualization](#18-diff-e-patch-visualization)
19. [Thread Goal (Objetivo da Thread)](#19-thread-goal-objetivo-da-thread)
20. [Context Compaction](#20-context-compaction)
21. [Available Commands (Registro no Cliente)](#21-available-commands-registro-no-cliente)
22. [Usage & Token Tracking](#22-usage--token-tracking)
23. [Cancelamento e Shutdown](#23-cancelamento-e-shutdown)
24. [Replay de Histórico (Load Session)](#24-replay-de-histórico-load-session)
25. [ConfigOptionUpdate (Dinâmico)](#25-configoptionupdate-dinâmico)
26. [Resumo de Todas as SessionUpdate Variants](#26-resumo-de-todas-as-sessionupdate-variants)
27. [Mapa de Eventos Internos → Notificações ACP](#27-mapa-de-eventos-internos--notificações-acp)
28. [Considerações para um Wrapper/Adapter](#28-considerações-para-um-wrapperadapter)

---

## 1. Visão Geral da Arquitetura

```
┌──────────────┐        ACP over stdio        ┌──────────────────┐
│   Cliente    │  ◄──── JSON-RPC-like ────►   │   codex-acp      │
│  (Zed/etc)   │                              │   (Rust agent)   │
└──────────────┘                              └──────┬───────────┘
                                                     │
                                              ┌──────▼───────────┐
                                              │   codex-rs       │
                                              │   (CodexThread)  │
                                              └──────────────────┘
```

- **`codex_agent.rs`** — Implementa o trait `Agent` do ACP: registra handlers para `initialize`, `authenticate`, `new_session`, `load_session`, `list_sessions`, `close_session`, `prompt`, `cancel`, `set_session_mode`, `set_session_model`, `set_session_config_option`, `logout`.
- **`thread.rs`** — O "cérebro" da interação: gerencia o `CodexThread`, consome `EventMsg` internos e os traduz em `SessionNotification` / `SessionUpdate` ACP enviados ao cliente.
- **Transporte:** stdio (stdin/stdout) via `ByteStreams`.

---

## 2. Ciclo de Vida da Sessão

| Etapa               | Método ACP                                     | Descrição                                                                                                                     |
| ------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| **Handshake**       | `InitializeRequest` → `InitializeResponse`     | Cliente envia capabilities; agente responde com `AgentCapabilities`, `auth_methods`, `PromptCapabilities`, `McpCapabilities`. |
| **Auth**            | `AuthenticateRequest` → `AuthenticateResponse` | Veja [§3](#3-autenticação).                                                                                                   |
| **Nova Sessão**     | `NewSessionRequest` → `NewSessionResponse`     | Cria `CodexThread`, retorna `session_id`, `modes`, `models`, `config_options`.                                                |
| **Carregar Sessão** | `LoadSessionRequest` → `LoadSessionResponse`   | Resume thread de rollout salvo; faz replay completo do histórico.                                                             |
| **Listar Sessões**  | `ListSessionsRequest` → `ListSessionsResponse` | Lista sessões paginadas (25 por página) com título, cwd, updated_at. Filtrável por `cwd`.                                     |
| **Prompt**          | `PromptRequest` → `PromptResponse`             | Envia conteúdo do usuário; retorna `StopReason` (`EndTurn` / `Cancelled`).                                                    |
| **Fechar**          | `CloseSessionRequest` → `CloseSessionResponse` | Shutdown gracioso do thread.                                                                                                  |

---

## 3. Autenticação

O agente declara três métodos de autenticação via `AgentAuthCapabilities`:

| Auth Method ID   | Tipo                 | Descrição                                                                                       |
| ---------------- | -------------------- | ----------------------------------------------------------------------------------------------- |
| `chatgpt`        | `AuthMethod::Agent`  | Login via browser/device code (ChatGPT subscription). Desabilitado se `NO_BROWSER` está setado. |
| `codex-api-key`  | `AuthMethod::EnvVar` | Requer `CODEX_API_KEY` no ambiente.                                                             |
| `openai-api-key` | `AuthMethod::EnvVar` | Requer `OPENAI_API_KEY` no ambiente.                                                            |

O agente também suporta `LogoutRequest` com `LogoutCapabilities`.

---

## 4. Prompt & Conteúdo de Entrada

O `PromptRequest` aceita um `Vec<ContentBlock>` que o adapter converte em `UserInput`:

| ContentBlock ACP                          | Conversão Interna                                 | Uso                                                     |
| ----------------------------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| `TextContent`                             | `UserInput::Text { text, text_elements }`         | Texto livre do usuário.                                 |
| `ImageContent`                            | `UserInput::Image { image_url }`                  | Imagens embutidas (data URI base64).                    |
| `ResourceLink`                            | `UserInput::Text` formatado como `[@name](uri)`   | Referência a recurso/arquivo (ex: `file://`, `zed://`). |
| `EmbeddedResource` (TextResourceContents) | `UserInput::Text` com bloco `<context ref="uri">` | Conteúdo embutido com referência.                       |
| `Audio`                                   | Ignorado                                          | —                                                       |

**Capabilities declaradas:** `PromptCapabilities { embedded_context: true, image: true }`.

---

## 5. Streaming de Resposta do Agente

O agente envia **chunks** incrementais ao cliente via `SessionNotification`:

| SessionUpdate       | Dados                                          | Descrição Visual                                                                                         |
| ------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `AgentMessageChunk` | `ContentChunk { content: ContentBlock::Text }` | Texto da resposta do agente (streaming caractere-a-caractere).                                           |
| `AgentThoughtChunk` | `ContentChunk { content: ContentBlock::Text }` | _Reasoning_ / pensamento do modelo (para "thinking" models). Separado visualmente da resposta principal. |
| `UserMessageChunk`  | `ContentChunk`                                 | Eco da mensagem do usuário (durante replay de histórico).                                                |

**Deduplicação delta vs. non-delta:** O adapter rastreia se recebeu deltas. Se sim, ignora o evento `AgentMessage`/`AgentReasoning` não-delta subsequente para evitar duplicação.

**Section Breaks:** `AgentReasoningSectionBreak` → envia `"\n\n"` como thought chunk para separar seções de raciocínio.

---

## 6. Sistema de Tool Calls

O coração da interação visual. Tool calls são enviados como `SessionUpdate::ToolCall` (criação) e `SessionUpdate::ToolCallUpdate` (atualizações).

### 6.1 ToolKind (Classificação Visual)

| ToolKind  | Quando                                              | Contexto                      |
| --------- | --------------------------------------------------- | ----------------------------- |
| `Read`    | `ParsedCommand::Read`, `ViewImageToolCall`          | Leitura de arquivo.           |
| `Edit`    | `ApplyPatchApproval`, `PatchApply*`                 | Edição de arquivo.            |
| `Execute` | `ParsedCommand::Unknown` (comandos shell genéricos) | Execução de comando.          |
| `Search`  | `ParsedCommand::ListFiles`, `ParsedCommand::Search` | Busca em arquivos/diretórios. |
| `Fetch`   | `WebSearchBegin`                                    | Busca web.                    |
| `Think`   | `GuardianAssessment`                                | Avaliação de segurança.       |
| `Other`   | Dynamic tools, MCP tools, Image generation          | Qualquer outro.               |

### 6.2 ToolCallStatus (Estado Visual)

| Status       | Significado                                             |
| ------------ | ------------------------------------------------------- |
| `Pending`    | Aguardando aprovação do usuário (tool call bloqueado).  |
| `InProgress` | Executando (streaming de output, aguardando resultado). |
| `Completed`  | Finalizado com sucesso.                                 |
| `Failed`     | Falhou (exit code ≠ 0, erro, ou rejeitado).             |

### 6.3 ToolCallContent (Conteúdo Visual)

| Tipo                    | Campo                           | Uso                                               |
| ----------------------- | ------------------------------- | ------------------------------------------------- |
| `Content(TextContent)`  | Texto livre                     | Output de comando, mensagens de erro, descrições. |
| `Content(ImageContent)` | `{ data, mime_type, uri }`      | Imagens geradas.                                  |
| `Content(ResourceLink)` | `{ name, uri }`                 | Link para arquivo (ex: ViewImageToolCall).        |
| `Diff`                  | `{ path, new_text, old_text? }` | Diff visual de edição de arquivo.                 |
| `Terminal`              | `{ terminal_id }`               | Terminal embarcado (veja §8).                     |

### 6.4 Campos Auxiliares

| Campo        | Tipo                    | Uso                                                                   |
| ------------ | ----------------------- | --------------------------------------------------------------------- |
| `title`      | `String`                | Título exibido (ex: "Read src/main.rs", "Edit foo.rs, bar.rs").       |
| `locations`  | `Vec<ToolCallLocation>` | Arquivos referenciados (para links/navegação).                        |
| `raw_input`  | `serde_json::Value`     | Input bruto (para debug/inspeção).                                    |
| `raw_output` | `serde_json::Value`     | Output bruto (para debug/inspeção).                                   |
| `meta`       | `Meta` (Map)            | Metadados estendidos (terminal_info, terminal_output, terminal_exit). |

### 6.5 Parsing Inteligente de Comandos

O adapter classifica comandos shell automaticamente:

| ParsedCommand            | title gerado                 | kind      | locations                               |
| ------------------------ | ---------------------------- | --------- | --------------------------------------- |
| `Read { name, path }`    | `"Read {name}"`              | `Read`    | `[{path}]`                              |
| `ListFiles { path }`     | `"List {dir}"`               | `Search`  | `[{path}]`                              |
| `Search { query, path }` | `"Search {query} in {path}"` | `Search`  | — (path é raiz de busca, não resultado) |
| `Unknown { cmd }`        | `cmd`                        | `Execute` | —                                       |

---

## 7. Sistema de Permissões e Aprovações

### 7.1 Tipos de Permissão

O adapter envia `RequestPermissionRequest` ao cliente com um `ToolCallUpdate` (status `Pending`) e opções. O cliente renderiza uma UI de aprovação.

| Tipo Interno           | Trigger                                                              | Opções Típicas                                                                            |
| ---------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| **ExecApproval**       | `ExecApprovalRequestEvent`                                           | Aprovar, Aprovar+lembrar padrão, Aprovar sessão, Negar, Abortar, Network policy amendment |
| **PatchApproval**      | `ApplyPatchApprovalRequestEvent`                                     | "Yes", "No, provide feedback"                                                             |
| **RequestPermissions** | `RequestPermissionsEvent`                                            | "Yes, for session", "Yes", "No"                                                           |
| **MCP Elicitation**    | `ElicitationRequestEvent` (com `codex_approval_kind: mcp_tool_call`) | "Allow", "Allow for this session", "Allow and don't ask again", "Cancel"                  |

### 7.2 PermissionOptionKind

| Kind           | Significado Visual                      |
| -------------- | --------------------------------------- |
| `AllowOnce`    | Aprovar desta vez.                      |
| `AllowAlways`  | Aprovar sempre (sessão ou persistente). |
| `RejectOnce`   | Rejeitar desta vez.                     |
| `RejectAlways` | Rejeitar e bloquear no futuro.          |

### 7.3 Fluxo de ExecApproval (Rich Options)

O adapter constrói opções dinâmicas baseadas em `available_decisions`:

| option_id                        | Label                                                                                                     | Quando aparece                             |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `approved`                       | "Yes, proceed" / "Yes, just this once"                                                                    | Sempre que `Approved` está disponível.     |
| `approved-execpolicy-amendment`  | "Yes, and don't ask again for commands that start with `X`"                                               | Quando há `proposed_execpolicy_amendment`. |
| `approved-for-session`           | "Yes, and don't ask again for this command in this session" / "Yes, and allow this host for this session" | Quando `ApprovedForSession` disponível.    |
| `network-policy-amendment-allow` | "Yes, and allow this host in the future"                                                                  | Quando há `NetworkPolicyAmendment(Allow)`. |
| `network-policy-amendment-deny`  | "No, and block this host in the future"                                                                   | Quando há `NetworkPolicyAmendment(Deny)`.  |
| `denied`                         | "No, continue without running it"                                                                         | Quando `Denied` disponível.                |
| `abort`                          | "No, and tell Codex what to do differently"                                                               | Quando `Abort` disponível.                 |
| `timed_out`                      | "Time out, tell Codex what to do differently"                                                             | Quando `TimedOut` disponível.              |

### 7.4 MCP Tool Approval Elicitation

Quando um MCP server envia uma elicitação com `meta.codex_approval_kind = "mcp_tool_call"`, o adapter:

1. Extrai `tool_title`, `connector_name`, `connector_description`, `tool_description`, `tool_params_display`.
2. Formata conteúdo rico com seções: mensagem, source/server, descrição, argumentos.
3. Gera opções de aprovação com base em `meta.persist` (`"session"`, `"always"`).
4. Encaminha via `request_permission` ACP.
5. Na resolução, envia `Op::ResolveElicitation` com a decisão + meta de persistência.

**Elicitações não-suportadas** (sem `codex_approval_kind` ou URL-based) são **auto-declinadas**.

---

## 8. Terminal Embarcado (Output de Comandos)

**Capability:** `ClientCapabilities.meta.terminal_output: true`

Quando o cliente suporta, o adapter envia output de comandos como terminal em tempo real:

| Notificação            | meta key          | Dados                                                     |
| ---------------------- | ----------------- | --------------------------------------------------------- |
| `ToolCall` (begin)     | `terminal_info`   | `{ terminal_id, cwd }` — inicializa terminal virtual.     |
| `ToolCallUpdate`       | `terminal_output` | `{ terminal_id, data }` — stream de bytes do stdout.      |
| `ToolCallUpdate` (end) | `terminal_exit`   | `{ terminal_id, exit_code, signal }` — finaliza terminal. |

**Fallback (sem terminal_output):** Acumula output e envia como bloco `Content` no `ToolCallUpdate` final, envolvido em code fence com extensão apropriada (`.sh`, `.md`, etc.).

**Terminal Interaction:** `TerminalInteractionEvent` (stdin enviado a processo ativo) é exibido como output adicional.

---

## 9. Planos (TODO / Roadmap)

O agente envia `SessionUpdate::Plan` com uma lista de `PlanEntry`:

```
PlanEntry {
    step: String,           // Descrição da etapa
    priority: Medium,       // Sempre Medium (placeholder)
    status: Pending | InProgress | Completed
}
```

- **Trigger:** `EventMsg::PlanUpdate(UpdatePlanArgs)`
- **Notificação:** `SessionUpdate::Plan(Plan::new(entries))`

O cliente pode renderizar como checklist/roadmap visual.

---

## 10. Modos de Sessão (Approval Presets)

| Mode ID       | Label            | Trust Project | Descrição                                     |
| ------------- | ---------------- | ------------- | --------------------------------------------- |
| `read-only`   | Read Only        | ✗             | Sem escrita, apenas leitura.                  |
| `auto`        | Auto (Workspace) | ✓             | Escrita no workspace, aprovações sob demanda. |
| `full-access` | Full Access      | ✓             | Sem sandbox, acesso total ao disco.           |

**Seleção:** Via `SetSessionModeRequest` ou `SetSessionConfigOptionRequest` com `config_id = "mode"`.

**Comportamento ao trocar:** Envia `Op::OverrideTurnContext` com `approval_policy` e `permission_profile` do preset. Se o modo confia no projeto, chama `set_project_trust_level(Trusted)`.

---

## 11. Seleção de Modelo e Reasoning Effort

### Modelos

O adapter lista modelos do `ModelsManager` e os apresenta como `SessionConfigSelectOption`:

```
config_id: "model"
category: Model
options: [
    { id: "o3", name: "o3", description: "..." },
    { id: "o4-mini", name: "o4-mini", description: "..." },
    ...
]
```

### Reasoning Effort

Aparece condicionalmente (quando o modelo suporta >1 effort):

```
config_id: "reasoning_effort"
category: ThoughtLevel
options: [
    { id: "low", name: "Low", description: "..." },
    { id: "medium", name: "Medium", description: "..." },
    { id: "high", name: "High", description: "..." },
]
```

Ambos são aplicados via `Op::OverrideTurnContext`.

---

## 12. Slash Commands

Registrados via `AvailableCommandsUpdate` e processados no `handle_prompt`:

| Comando                   | Input                       | Op Interno                                            | Descrição                                |
| ------------------------- | --------------------------- | ----------------------------------------------------- | ---------------------------------------- |
| `/review`                 | Opcional: instruções custom | `Op::Review { target: UncommittedChanges \| Custom }` | Revisa mudanças não commitadas.          |
| `/review-branch <branch>` | Nome da branch              | `Op::Review { target: BaseBranch }`                   | Revisa diff contra branch base.          |
| `/review-commit <sha>`    | SHA do commit               | `Op::Review { target: Commit }`                       | Revisa mudanças de um commit.            |
| `/init`                   | —                           | `Op::UserInput` com prompt AGENTS.md                  | Gera arquivo AGENTS.md de guia do repo.  |
| `/compact`                | —                           | `Op::Compact`                                         | Sumariza conversa para liberar contexto. |
| `/logout`                 | —                           | Logout + `Error::auth_required()`                     | Faz logout e força re-autenticação.      |

**Comportamento:** `/review`, `/review-branch`, `/review-commit` entram em **Review Mode** (§13). Qualquer outro `/comando` desconhecido é enviado como `Op::UserInput` normal.

### AvailableCommand Schema

```
AvailableCommand {
    name: "review",
    description: "Review my current changes and find issues",
    input: UnstructuredCommandInput { placeholder: "optional custom review instructions" }
}
```

---

## 13. Review Mode (Revisão de Código)

**Ciclo:**

1. `EnteredReviewMode(ReviewRequest)` — Início (logging apenas, sem notificação visual).
2. `ExitedReviewMode(ExitedReviewModeEvent)` — Fim com output:
   - `findings: Vec<ReviewFinding>` — Lista de problemas encontrados.
   - `overall_explanation: String` — Explicação geral.
   - `overall_confidence_score: f64` — Score de confiança.
3. **Output visual:** Se há findings, formata com `format_review_findings_block()`. Se não, usa `overall_explanation`.
4. Enviado como `AgentMessageChunk` (texto da revisão).

---

## 14. Guardian Assessment (Segurança)

O Guardian avalia ações do agente e emite assessments:

| Status       | ToolCallStatus Visual |
| ------------ | --------------------- |
| `InProgress` | `InProgress`          |
| `Approved`   | `Completed`           |
| `Denied`     | `Failed`              |
| `Aborted`    | `Failed`              |
| `TimedOut`   | `Failed`              |

**Conteúdo visual:**

- Status textual (In progress / Approved / Denied / Aborted / Timed out)
- Action summary (ex: `shell npm install`, `exec /bin/ls -l`, `apply_patch touching 3 files`, `network access to api.example.com`, `MCP search_docs on Docs`)
- Risk level (se disponível)
- Rationale (se disponível)

**ToolKind:** `Think` (exibe como "pensamento" de segurança).

---

## 15. Web Search

| Evento                  | Ação Visual                                                                                   |
| ----------------------- | --------------------------------------------------------------------------------------------- |
| `WebSearchBegin`        | `ToolCall { kind: Fetch, title: "Searching the Web", status: InProgress }`                    |
| `WebSearchEnd`          | `ToolCallUpdate` com título dinâmico: "Searching for: X", "Opening: URL", "Finding: X in URL" |
| Próximo evento qualquer | `ToolCallUpdate { status: Completed }` — fecha a busca.                                       |

---

## 16. Image Generation

| Evento                 | Ação Visual                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `ImageGenerationBegin` | `ToolCall { kind: Other, title: "Image generation", status: InProgress }`                            |
| `ImageGenerationEnd`   | `ToolCallUpdate { status, content: [Text("Revised prompt: ..."), Image({ data, mime_type, uri })] }` |

O `saved_path` local é incluído como `uri` no `ImageContent`.

---

## 17. MCP (Model Context Protocol)

### MCP Servers

O cliente pode fornecer MCP servers via `NewSessionRequest.mcp_servers`:

| Tipo ACP           | Conversão                                                     |
| ------------------ | ------------------------------------------------------------- |
| `McpServer::Http`  | `McpServerTransportConfig::StreamableHttp { url, headers }`   |
| `McpServer::Stdio` | `McpServerTransportConfig::Stdio { command, args, env, cwd }` |
| `McpServer::Sse`   | Não suportado.                                                |

### MCP Tool Calls

| Evento             | Ação Visual                                                                         |
| ------------------ | ----------------------------------------------------------------------------------- |
| `McpToolCallBegin` | `ToolCall { title: "Tool: {server}/{tool}", status: InProgress }`                   |
| `McpToolCallEnd`   | `ToolCallUpdate { status: Completed/Failed, content: [parsed MCP content blocks] }` |

### MCP Startup

`McpStartupUpdateEvent` e `McpStartupCompleteEvent` são logados mas não enviados ao cliente.

### MCP Elicitation

Veja [§7.4](#74-mcp-tool-approval-elicitation).

---

## 18. Diff e Patch Visualization

Para edições de arquivo (`ApplyPatch` / `PatchApply*`), o adapter extrai:

### De `FileChange`:

| Tipo                      | ToolCallContent                                                          |
| ------------------------- | ------------------------------------------------------------------------ |
| `Add { content }`         | `Diff { path, new_text: content }`                                       |
| `Delete { content }`      | `Diff { path, new_text: "", old_text: content }`                         |
| `Update { unified_diff }` | `Diff { path, new_text, old_text }` — parsed de hunks do `diffy::Patch`. |

### De `apply_patch` (replay):

Usa `codex_apply_patch::parse_patch` para extrair hunks:

| Hunk                          | Conversão                                                  |
| ----------------------------- | ---------------------------------------------------------- |
| `AddFile { path, contents }`  | `Diff { path, new_text: contents }`                        |
| `DeleteFile { path }`         | `Diff { path, new_text: "", old_text: "[file deleted]" }`  |
| `UpdateFile { path, chunks }` | `Diff { path, new_text, old_text }` — agrupados por chunk. |

### Título automático

- `"Edit file1.rs, file2.rs"` — múltiplos arquivos
- `"Edit file.rs"` — arquivo único
- `"Edit"` — sem arquivos

### Locations

Inclui paths absolutos (cwd + relativo) para navegação no editor.

---

## 19. Thread Goal (Objetivo da Thread)

`ThreadGoalUpdatedEvent` → enviado como `AgentMessageChunk` com texto formatado:

```
Goal updated (active): Ship the goal update
Goal updated (complete): Implement feature X
Goal updated (budget limited): ...
Goal updated (paused): ...
```

**Status possíveis:** `Active`, `Paused`, `BudgetLimited`, `Complete`.

---

## 20. Context Compaction

`EventMsg::ContextCompacted` → `AgentMessageChunk("Context compacted\n")`.

Informa o usuário que o contexto foi comprimido para liberar espaço na janela.

---

## 21. Available Commands (Registro no Cliente)

Após o `Load`, o adapter envia com delay de 200ms:

```
SessionUpdate::AvailableCommandsUpdate([
    { name: "review", description: "Review my current changes and find issues",
      input: Unstructured("optional custom review instructions") },
    { name: "review-branch", description: "Review the code changes against a specific branch",
      input: Unstructured("branch name") },
    { name: "review-commit", description: "Review the code changes introduced by a commit",
      input: Unstructured("commit sha") },
    { name: "init", description: "create an AGENTS.md file with instructions for Codex" },
    { name: "compact", description: "summarize conversation to prevent hitting the context limit" },
    { name: "logout", description: "logout of Codex" },
])
```

O cliente pode renderizar estes como botões ou menu de slash commands.

---

## 22. Usage & Token Tracking

`TokenCountEvent` → `SessionUpdate::UsageUpdate`:

```
UsageUpdate {
    tokens_used: u64,     // tokens no contexto
    context_window: u64   // tamanho da janela
}
```

O cliente pode renderizar como barra de progresso ou indicador de uso.

---

## 23. Cancelamento e Shutdown

| Ação                | Fluxo                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------- |
| **Cancelar prompt** | `CancelNotification` → `Op::Interrupt` → aborta interações pendentes. Resultado: `StopReason::Cancelled`. |
| **Fechar sessão**   | `CloseSessionRequest` → `Op::Shutdown` → aguarda `ShutdownComplete`. Aborta interações pendentes.         |
| **Erro**            | `StreamErrorEvent` (logado) / `ErrorEvent` (retorna erro ao cliente).                                     |

---

## 24. Replay de Histórico (Load Session)

Ao carregar uma sessão existente, o adapter faz replay completo:

### EventMsg → Notificação

| EventMsg                   | Notificação                     |
| -------------------------- | ------------------------------- |
| `UserMessage`              | `UserMessageChunk`              |
| `AgentMessage`             | `AgentMessageChunk`             |
| `AgentReasoning`           | `AgentThoughtChunk`             |
| `AgentReasoningRawContent` | `AgentThoughtChunk`             |
| `ThreadGoalUpdated`        | `AgentMessageChunk` (formatado) |

### ResponseItem → ToolCall

| ResponseItem                                          | ToolCall gerado                                    |
| ----------------------------------------------------- | -------------------------------------------------- |
| `FunctionCall { shell/container.exec/shell_command }` | Parsing inteligente com `parse_command_tool_call`. |
| `FunctionCall` genérico                               | `ToolCall { kind: Other }`                         |
| `FunctionCallOutput`                                  | `ToolCallUpdate { status: Completed }`             |
| `LocalShellCall`                                      | Parsing de comando com título rico.                |
| `CustomToolCall { apply_patch }`                      | Parsing de patch com diffs.                        |
| `CustomToolCall` genérico                             | `ToolCall { kind: Other }`                         |
| `WebSearchCall`                                       | `ToolCall { kind: Search }`                        |
| `ImageGenerationCall`                                 | `ToolCall { kind: Other }` com ImageContent.       |

---

## 25. ConfigOptionUpdate (Dinâmico)

Sempre que mode, model ou reasoning effort muda, o adapter emite:

```
SessionUpdate::ConfigOptionUpdate([
    SessionConfigOption::select("mode", "Approval Preset", current, [...options]),
    SessionConfigOption::select("model", "Model", current, [...options]),
    SessionConfigOption::select("reasoning_effort", "Reasoning Effort", current, [...options]),
])
```

Cada opção tem `category` (`Mode`, `Model`, `ThoughtLevel`) e `description`.

**Deduplicação:** Só envia se houve mudança real desde o último envio.

---

## 26. Resumo de Todas as SessionUpdate Variants

| Variant                   | Direção        | Uso Principal                                       |
| ------------------------- | -------------- | --------------------------------------------------- |
| `AgentMessageChunk`       | Agent → Client | Texto de resposta (streaming).                      |
| `AgentThoughtChunk`       | Agent → Client | Reasoning/pensamento (streaming).                   |
| `UserMessageChunk`        | Agent → Client | Eco de mensagem do usuário (replay).                |
| `ToolCall`                | Agent → Client | Criação de tool call (início).                      |
| `ToolCallUpdate`          | Agent → Client | Atualização de tool call (progresso/fim/aprovação). |
| `Plan`                    | Agent → Client | Roadmap/TODO de etapas.                             |
| `UsageUpdate`             | Agent → Client | Tokens usados vs. janela de contexto.               |
| `AvailableCommandsUpdate` | Agent → Client | Lista de slash commands disponíveis.                |
| `ConfigOptionUpdate`      | Agent → Client | Opções de config atualizadas (mode/model/effort).   |

---

## 27. Mapa de Eventos Internos → Notificações ACP

```
CODEX EVENT                     →  ACP NOTIFICATION(S)
─────────────────────────────────────────────────────────────
AgentMessageContentDelta        →  AgentMessageChunk(delta)
AgentReasoningSectionBreak      →  AgentThoughtChunk("\n\n")
ReasoningContentDelta           →  AgentThoughtChunk(delta)
ReasoningRawContentDelta        →  AgentThoughtChunk(delta)
AgentMessage (non-delta)        →  AgentMessageChunk(message) [só se não houve delta]
AgentReasoning (non-delta)      →  AgentThoughtChunk(text) [só se não houve delta]
AgentReasoningRawContent (nd)   →  AgentThoughtChunk(text) [só se não houve delta]
ThreadGoalUpdated               →  AgentMessageChunk(formatted)
PlanUpdate                      →  Plan(entries)
TokenCount                      →  UsageUpdate(used, window)
ExecApprovalRequest             →  ToolCall(Pending) + request_permission(options)
ExecCommandBegin                →  ToolCall(InProgress) [+ Terminal se suportado]
ExecCommandOutputDelta          →  ToolCallUpdate(meta: terminal_output) OU acumula
ExecCommandEnd                  →  ToolCallUpdate(Completed/Failed) [+ terminal_exit]
TerminalInteraction             →  ToolCallUpdate(meta: terminal_output)
ApplyPatchApprovalRequest       →  ToolCall(Pending) + request_permission(Yes/No)
PatchApplyBegin                 →  ToolCall(InProgress)
PatchApplyUpdated               →  ToolCallUpdate(InProgress, diffs)
PatchApplyEnd                   →  ToolCallUpdate(Completed/Failed)
DynamicToolCallRequest          →  ToolCall(InProgress)
DynamicToolCallResponse         →  ToolCallUpdate(Completed/Failed)
McpToolCallBegin                →  ToolCall(InProgress, "Tool: server/name")
McpToolCallEnd                  →  ToolCallUpdate(Completed/Failed)
WebSearchBegin                  →  ToolCall(Fetch, "Searching the Web")
WebSearchEnd                    →  ToolCallUpdate(title dinâmico)
ImageGenerationBegin            →  ToolCall(Other, "Image generation")
ImageGenerationEnd              →  ToolCallUpdate(content: text + image)
ViewImageToolCall               →  ToolCall(Read, ResourceLink)
ElicitationRequest (supported)  →  ToolCall(Pending) + request_permission
ElicitationRequest (unsupported)→  Auto-decline (sem UI)
GuardianAssessment              →  ToolCall/Update(Think, status + conteúdo)
RequestPermissions              →  ToolCall(Pending) + request_permission(Yes/No)
ExitedReviewMode                →  AgentMessageChunk(review text)
Warning / GuardianWarning       →  AgentMessageChunk(warning text)
ContextCompacted                →  AgentMessageChunk("Context compacted")
TurnComplete                    →  (internamente resolve o prompt com EndTurn)
TurnAborted                     →  (internamente resolve o prompt com Cancelled)
ShutdownComplete                →  (internamente resolve o prompt com Cancelled)
Error                           →  (retorna erro ao cliente)
```

---

## 28. Considerações para um Wrapper/Adapter

### O que implementar no lado cliente

1. **Renderizar `AgentMessageChunk`** como chat bubbles de texto com streaming.
2. **Renderizar `AgentThoughtChunk`** como seção colapsável/diferenciada de "raciocínio".
3. **Renderizar `ToolCall`** como card com:
   - Ícone por `ToolKind` (📖 Read, ✏️ Edit, ▶️ Execute, 🔍 Search, 🌐 Fetch, 💭 Think, 🔧 Other)
   - `title` como header
   - `locations` como links clicáveis
   - Status com indicador visual (spinner, check, X)
   - Conteúdo: texto, diff, imagem, terminal
4. **Permission UI:** Quando `ToolCall.status == Pending`, mostrar opções de `request_permission` como botões.
5. **Terminal output:** Se `ClientCapabilities.meta.terminal_output = true`, renderizar `ToolCallContent::Terminal` como bloco de terminal ANSI.
6. **Diff viewer:** Para `ToolCallContent::Diff`, renderizar diff visual lado-a-lado ou inline com `old_text`/`new_text`.
7. **Plan:** Para `SessionUpdate::Plan`, renderizar checklist com status icons.
8. **Usage bar:** Para `UsageUpdate`, mostrar barra `tokens_used / context_window`.
9. **Config options:** Para `ConfigOptionUpdate`, renderizar dropdowns/seletores para mode, model, reasoning_effort.
10. **Available commands:** Para `AvailableCommandsUpdate`, registrar slash commands com autocomplete.
11. **Image:** Para `ImageContent` em tool calls, renderizar imagem inline.

### Estrutura de mensagens mínima para replicar

```
Cliente → Agent:  InitializeRequest
Cliente → Agent:  AuthenticateRequest
Cliente → Agent:  NewSessionRequest { cwd, mcp_servers }
Cliente → Agent:  PromptRequest { session_id, prompt: [ContentBlock] }
Cliente ← Agent:  SessionNotification { session_id, update: SessionUpdate }
Cliente → Agent:  CancelNotification { session_id }           // cancelamento
Cliente → Agent:  RequestPermissionResponse { outcome }       // resposta de aprovação
Cliente → Agent:  SetSessionModeRequest { session_id, mode_id }
Cliente → Agent:  SetSessionModelRequest { session_id, model_id }
Cliente → Agent:  SetSessionConfigOptionRequest { session_id, config_id, value }
Cliente → Agent:  CloseSessionRequest { session_id }
```

### Paralelismo

- O adapter suporta **múltiplos tool calls paralelos** (ex: dois comandos shell simultâneos).
- **Permissões pendentes não bloqueiam** outros eventos: enquanto uma aprovação está pendente, o agente pode continuar enviando mensagens e outros tool calls.
- O `ThreadActor` usa `tokio::select!` com biased polling: prioriza mensagens internas, depois resoluções de permissão, depois eventos do thread.

---

> **Nota:** Este documento reflete a implementação em `codex-acp` v0.14.0 (tag `rust-v0.129.0` do codex-rs).
> Eventos marcados como "ignorados" no match (subagent, collab, realtime, voice, etc.) indicam funcionalidades
> que existem no protocolo interno mas não são expostas via ACP ainda.
