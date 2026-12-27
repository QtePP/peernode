# Session-bound participants

A Bot is the participant. A native Codex thread or DSH Session provides a connection to it. A machine, VM, relay, signer or display label cannot identify a caller. Reuse an existing mapping in its original runtime, workspace, and optional agent namespace. Do not infer a role from a title or pass a parent ID as a child ID.

## Read-only identity

`peer-node/session-bots` exports `openSessionBots`, `sessionBotId`, `signedBotId`, `createSelfTools` and `renderSelfContext`. A host owns the index and verifies the subject. This example does not start a model, register keys or connect to a relay.

```js
import { openSessionBots, createSelfTools } from 'peer-node/session-bots'

export async function localView(native) {
  const core = openSessionBots()
  try {
    const { runtime, workspace, sessionId } = native
    const ref = { runtime, workspace, sessionId }
    const { sid } = core.record({ ...ref, event: 'created' })
    const tools = createSelfTools({ core, sid, current: () => ({ ...ref, bindings: [] }) })
    try {
      return await tools.call('peernode_self', {})
    } finally {
      tools.dispose()
    }
  } finally {
    core.close()
  }
}
```

This example reports `local-only`. For `bound`, the trusted host verifies an existing registration, calls `core.observeAddress(sid,{serverId,address})`, and supplies a unique current binding from the same native workspace and relay. Reject missing, moved or contradictory bindings. A disposed scope cannot be reused. No identity query grants execution. The separate task surface still requires its assignment, role, verified lineage and caller authorization.

Keep the direct native parent, confirmed creator, address issuer, team lead and independent reviewer distinct. Unobserved data must stay unknown. A membership snapshot does not authorize any team operation. Preserve the full binding for comparisons and show short references in model prompts.

## Host adapters

- `peer-node/codex-identity` exports a JSON-RPC self handler and a host-side dynamic declaration reader. The adapter requires an authenticated, private stdio connection and verified `lookup`, `open` and `server` callbacks. Reconcile the host's live turn with its native activity records before and after every query. Never expose this handler as an unauthenticated network endpoint. The reader takes a trusted local state file and uses the validated session metadata header when declaration rows are absent. Stored declarations do not install a handler.
- [DSH integration](../integration/dsh-identity-host.mjs) mounts on the exact Agent, session and step. Supply `resolve(agent)`, explicit Team visibility and an owner-controlled source. A late first registration may replace a disposable preview. Once pinned, a changed address or revision invalidates the handle. Native Team mode and membership come from the running Team service.
- The optional [Desktop reader](../integration/dsh-desktop-read.mjs) targets POSIX hosts with the matching enrollment, relay, role and native session schemas. Its macOS [bundle publisher](../integration/tools/publish-self.mjs) is an explicit local installation utility. It never edits the application profile. Other hosts can supply their own verified data source. No machine-specific settings, account records, transcripts or signing material are distributed.

## Verify

From the repository root with Node.js 24 or later and the package dependencies installed, run

```sh
node --test packages/peer-node/test/*.test.mjs integration/test/*.test.mjs
```

The tests use fixtures and disposable databases. Production acceptance requires separate native evidence of the request, the current thread and turn, a successful callback, a matching identity and the final answer. Count a host preflight or an identity already present in a prompt separately.
