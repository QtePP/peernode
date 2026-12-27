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

## Collaboration and work history

A scope contains one verified caller and a host-approved set of native members. Pass a separate, private SQLite file to `openParticipation` from `peer-node/participation`. The journal contains identity and work references, not signing keys, chat history or task bodies. Use a private directory. Reopen existing data in query-only mode for read paths. Current snapshots and one-time enrollment records must agree before a participant can act. An existing job, inbox or execution grant is never inherited.

### Who created a Bot

1. Record the native actor and its immediate parent with the existing session APIs. Verify both current address references.
2. Collect a corroborating receipt with [Codex creation](../packages/peer-node/adapters/codex/creation.mjs) or [DSH creation](../integration/dsh-creation.mjs). The former compares a unique spawn edge, source metadata, workspace, account and creation order. The latter correlates a native child descriptor, catalog entry, indexed call and successful activation. The bounded local decoder projects only the required spawn fields from compressed calls.
3. Call `core.observeNativeCreation(childSid,proof)` from the trusted host. The child and parent queries then expose matching `creatorSid` and `createdChildren`. The existing `children` array describes native edges. Without evidence, the creator remains unknown. A Codex resume can refresh an indexed timestamp. The journal keeps the first attestation when the same native pair and both immutable peer bindings agree.

### How to collaborate

Make the opt-in membership service available only to approved hosts. Keep the original self-only provider separate. Codex hosts can expose `createCodexCooperationHandler` from `peer-node/codex-identity`. DSH hosts may explicitly enable `participation` for the selected workspaces. Scope each connection to the current participant and step. Require independent live verification for every write. The host owns `workspace`, `runtime`, `sessionId`, `serverId`, `members`, and the independent `authorize` callback. A caller cannot supply them as tool arguments.

| Requested action | Host behavior |
| --- | --- |
| `list` | Return approved candidates, active invitations, mutually agreed memberships and attributable task metadata. Read-only callers cannot modify the journal. |
| `available` with a public task identifier in `teamId` | Opt into discovery by other opted-in actors in this runtime, workspace and task scope for one hour. `hide` ends that visibility. Use `discoverParticipants` to intersect the results with verified active bindings. No job text, address or secret belongs in the identifier. |
| `invite` | Prefer an existing native team covering the proposed audience. Otherwise use the complete `memberRef`, a stable `requestId`, a `teamId`, and for groups the full `memberRefs` excluding the caller. Never select by a display prefix. |
| `accept`, `decline`, `withdraw`, `leave` | Require the exact invitation ID, correct actor, current roster and profile versions. All named recipients must agree before the team is confirmed. Hiding a discovery topic does not withdraw an existing invitation or membership. |
| `review` | DSH only. The native lead can explicitly review a different member's completed task at its exact current revision. The host checks evidence before recording the decision. |

The native tools remain the task owners. For Codex, keep the project board's claim, submission and independent review process. The [Hive adapter](../packages/peer-node/adapters/codex/hive.mjs) accepts the host's verified mapping and public artifact root. Only a subject-scoped, content-verified acceptance earns credit. Unscoped counting does not import credits.

For DSH, use `list_agents`, `team_task_get` or `team_task_list`, and `team_task_update` with the current revision. Do not combine owner and unowned filters. The [observer](../integration/dsh-task-observer.mjs) checks the native caller, committed event and successful tool outcome. Only a worker's own claim and completion can be reviewed. The reviewer must inspect the result separately. The [write-time check](../integration/dsh-task-proof.mjs) reopens native state, rejects stale or reassigned work, and validates the board, owner, revision and completion time.

Reputation reports reviewed totals, successful outcomes and distinct reviewers by source. Acknowledgment, invitations, membership, task creation and completion alone earn nothing. A task cannot mint additional credit by replay or reopening. This is host-local evidence, without a transferable score, execution authority, network publication or global reputation consensus.
