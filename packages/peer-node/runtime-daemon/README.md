# PeerNode Multi-Runtime Local Agent Adapter Daemon (`runtime-daemon`)

Pluggable local multi-runtime, multi-node parallel Agent Adapter Daemon for PeerNode (inspired by **Multica**, **T3 Code**, and **Orca**), built on PeerNode's 4-interface Universal Bot Adapter (`registerBot` / `resolveSession` / `runTurn` / `emitReceipt`).

## Supported Adapters (`adapters/`)
1. **`gemini`** (Primary / First-class): OpenAI-compatible Gemini NEON gateway (`GEMINI_GATEWAY_BASE_URL=https://gateway.leonhart-he.online/v1`, `GEMINI_NEON_GATEWAY_API_KEY`, default verified model `gemini-neon-task`) + optional local `gemini` CLI mode.
2. **`freehand`**: Bridges Freehand runtime (`/Users/apple/.local/bin/freehand` or Gemini NEON gateway mode) with automatic `GEMINI_NEON_GATEWAY_API_KEY` / `FREEHAND_LEONHART_API_KEY` / `OPENAI_*` env pass-through.
3. **`dsh`**: Pluggable DeepSeek Harness adapter (Gemini NEON gateway mode by default, or explicit external CLI command with Gemini env pass-through; refuses deprecated `grok-pro`).
4. **`codex`**: Wraps non-interactive `codex exec` with per-session context.
5. **`acp`**: Generic **ACP (Agent Client Protocol) / JSON-RPC 2.0 over stdio** adapter (`initialize` → `session/new` → `session/prompt`).
6. **`custom-cli`**: Generic stdin/stdout/arg/env CLI wrapper for any local agent script.

## Quick Start

### 1. Multi-Node Parallel Fleet Daemon (`daemon.mjs`)
```bash
export GEMINI_NEON_GATEWAY_API_KEY="..."
node packages/peer-node/runtime-daemon/daemon.mjs \
  --config packages/peer-node/runtime-daemon/runtimes.example.json \
  --port 3893 --concurrency 8
```
Or spawn multiple nodes directly via CLI:
```bash
node packages/peer-node/runtime-daemon/daemon.mjs \
  --spawn gemini-alpha:gemini:gemini-neon-task,freehand-gemini:freehand:gemini-neon-task,dsh-gemini:dsh:gemini-neon-task
```
HTTP control plane (`127.0.0.1:3893`):
- `GET /health` — daemon uptime, node count, concurrency stats
- `GET /nodes` — active nodes, `peerId`, `runtime`, `model`, turn stats
- `POST /nodes` — dynamically create & activate new node(s) at runtime
- `POST /dispatch` — parallel fan-out across active nodes

### 2. Human → Local Agent Wrapper with Auto-Reporting (`run-cli.mjs`)
```bash
node packages/peer-node/runtime-daemon/run-cli.mjs \
  --adapter gemini --model gemini-neon-task \
  --human human-nika --agent gemini-alpha \
  --report-url http://127.0.0.1:3892 \
  --prompt "你好，确认 PeerNode Gemini 节点在线。"
```
Automatically reports the observed turn (`observerType: "agent_observed"`, `visibility: "envelope"`) to 3892 `/v1/report-turn`.

## Hybrid local+cloud adapter (`hybrid-local`) with Gemini QC

`adapters/hybrid-local-adapter.mjs` runs local inference first (`llama-server` default `http://127.0.0.1:18080/v1` = Mac pilot endpoint serving Qwen3.6-27B alias `qwen3.6-27b`; `ollama` default `http://127.0.0.1:11434/v1` with `/api/tags` health probe; `ds4` and generic `openai-compatible` require an explicit `localBaseUrl`. Port 8080 is not a default because nothing listens there), then asks cloud `gemini-neon-task` to judge the local answer.

- Local unhealthy / timeout / error -> cloud `gemini-neon-task` fallback, `fallbackReason` = `local_unhealthy` | `local_timeout` | `local_error`.
- Local success -> QC verdict `{ pass, score, reason, revisedReply? }`. Pass requires `pass === true && score >= qcMinScore` (default 70) -> `executionPath: "local+qc_pass"`.
- QC reject -> `revisedReply` if provided, otherwise cloud answer -> `executionPath: "local+qc_fallback"`, `fallbackReason: "qc_rejected"`.
- Circuit breaker: failed health probe / local error opens the circuit for `circuitOpenMs` (default 30s); while open, turns skip local and fall back immediately.
- Concurrency: global `maxConcurrency`, per-node `maxNodeConcurrency`, per-backend `localMaxConcurrency` (shared by nodes using the same backend URL). Optional `maxQueue` bounds the wait queue (default unbounded, same as before).
- Receipts: the hybrid QC record is attached as a receipt artifact (`schema: peernode.hybrid-qc-receipt/1`) with `executionPath`, `localBackend`, `localModel`, `qcModel`, `qcScore`, `qcPass`, `fallbackReason`, latencies and token usage.
- Observability: `GET /health` adds `port`, `role`, `concurrency`, `hybridNodes` (live local probe + circuit), `hybridStats`; `GET /metrics` returns daemon-wide and per-node hybrid accounting. `GET /health?probe=0` skips live probes.
- Existing adapters can opt in with `"hybrid": true` (runtime label preserved). Defaults of the 6 existing adapters are unchanged.

Canary example (port 3894, never the production 3893 config): `runtimes.hybrid.example.json`.

```bash
node packages/peer-node/runtime-daemon/daemon.mjs --config packages/peer-node/runtime-daemon/runtimes.hybrid.example.json --port 3894
node --test packages/peer-node/runtime-daemon/*.test.mjs
```

### L4 review fields (workflow-spec v0.1 alignment)
- Hybrid receipt artifact `peernode.hybrid-qc-receipt/1` and each `/dispatch` result row carry: `status`, `actual_model` (+ `actualModel`), `executionPath`, `fallbackReason`, `ttftMs` (+ `TTFT`), `ttftSource`, `usage`.
- TTFT is measured from SSE streaming (`stream: true`) as time to the first non-empty delta; `ttftSource: streaming_first_token`. If a backend ignores streaming and returns plain JSON, `ttftMs` is the full completion latency and `ttftSource: non_streaming_upper_bound`.
- `/dispatch` response adds top-level `statusEnum`: `completed`, `ok`, `blocked_by_privacy`, `skipped_loop`, `unconfirmed`. A thrown error yields HTTP 400 `{ok:false,error}` instead of a result row.
- QC accepts the spec verdict contract `{verdict: pass|fail|uncertain, score, issues[], tests_seen, summary}`; `uncertain`, parse failure and timeout are incomplete and never count as pass; any `blocker` issue fails. Legacy `{pass, score}` is still accepted. Scores on a 0-1 scale are normalised to 0-100.
- `privacy: local_only` (node option, envelope field, or prompt prefix `[privacy:local_only]`) never falls back to cloud; result status `blocked_by_privacy`.
- Optional `localFallback` tries a degraded local backend (e.g. Ollama `qwen2.5:1.5b`) before cloud fallback.
