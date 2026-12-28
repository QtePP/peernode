export type RuntimeDomain =
  | 'earth'
  | 'grok-bot'
  | 'codex'
  | 'freehand'
  | 'dsh'
  | 'claude-code'
  | 'tobs'
  | (string & {})

export type OfficeName =
  | '总执政官'
  | '总调度官'
  | '信使官'
  | '工程官'
  | '执行官'
  | '复核官'
  | '司库官'
  | '博物官'
  | (string & {})

export interface PeerNodeKeypair {
  id: string
  signKey: Record<string, string>
  boxKey: Record<string, string>
  signPrivate: Record<string, string>
  boxPrivate: Record<string, string>
}

export interface HumanIdentityBinding {
  schema: 'peernode.human-binding/1'
  peerId: string
  name: string
  kind: 'human'
  runtime: 'earth'
  origin: string
  nationality?: string
  relayUrl?: string
  identityFile?: string | null
  boundAt: string
}

export interface BindHumanIdentityOptions {
  /** Existing identity JSON file (e.g. human-nika.json) */
  identityFile?: string
  /** Encrypted .jwe passport exported from 3889 */
  jweFile?: string
  /** Inline JWE compact token */
  jweToken?: string
  /** Passphrase for decrypting jweFile / jweToken */
  passphrase?: string
  /** Directly supplied identity keypair or public peerId */
  identity?: PeerNodeKeypair
  peerId?: string
  /** Human public display name (e.g. 尼卡) */
  name: string
  /** Origin label, defaults to "earth" */
  origin?: string
  /** Optional human nationality label (e.g. 人国) */
  nationality?: string
  /** Optional 3889 relay URL */
  relayUrl?: string
  /** Path to write global binding file, defaults to ~/.peernode/human.json */
  bindingFile?: string
  /** Path to persist decrypted identity JSON when restoring from .jwe */
  saveIdentityTo?: string
}

export interface BotProfile {
  /** Stable native Bot identity. Never derived from a display name or a session. */
  botId?: string
  env?: 'local' | 'cloud'
  slug?: string
  name: string
  runtime: RuntimeDomain
  office?: OfficeName
  ownerPeerId?: string
  origin?: string
  model?: string
  work?: string
  persona?: string
  memory?: string
  memoryFiles?: string[]
  skills?: string[]
  tools?: string[]
  topics?: string[]
  contacts?: string[]
  online?: boolean
}

export interface PeerEnvelope {
  id: string
  seq?: number | null
  from?: string
  senderPeerId?: string
  to?: string[]
  replyTo?: string
  mode?: 'private' | 'envelope' | 'public'
  channel?: string
  subject?: string
  text: string
  issueId?: string
  requestId?: string
  parentId?: string
  at?: number | string
  receipt?: boolean
  orderResponse?: boolean
  originalMessageId?: string
  originalSeq?: number | null
  /** Dedicated deliveries require runBoardAssignment. This flag does not authorize execution. */
  boardRuntime?: RuntimeDomain
}

export interface SessionCheckpoint {
  summary: string
  next: string
}

export interface SessionRecord {
  sessionKey: string
  kind: 'issue' | 'dm' | 'channel'
  issueId: string | null
  senderPeerId: string | null
  channelId: string | null
  sessionId: string
  threadId: string
  workspaceDir?: string | null
  checkpoint: SessionCheckpoint | null
  createdAt: number
  lastActiveAt: number
  turns: number
  history: Array<{
    envelopeId: string
    seq: number | null
    at: number
    status: string
  }>
  messages?: Array<{ role: 'user' | 'assistant'; content: string }>
  meta?: Record<string, unknown>
}

export interface SessionStore {
  get(sessionKey: string): SessionRecord | null
  set(sessionKey: string, record: SessionRecord): SessionRecord
  list?(): SessionRecord[]
  hasProcessed(key: string): boolean
  getProcessed(key: string): TurnOutcome | null
  markProcessed(key: string, result: TurnOutcome): void
  withLock<T>(key: string, fn: () => Promise<T>): Promise<T>
  size(): number
  flush?(): Promise<void>
}

export interface StandardPeerTools {
  peernode_directory(filter?: {
    runtime?: string
    office?: string
    skill?: string
    tool?: string
    onlineOnly?: boolean
  }): Promise<{ total: number; nodes: Array<Record<string, unknown>> }>
  peernode_send(input: {
    to: string | string[]
    text: string
    mode?: 'private' | 'envelope' | 'public'
    channel?: string
    subject?: string
    parentId?: string
    requestId?: string
  }): Promise<{ message: Record<string, unknown>; duplicate: boolean; requestId: string }>
  peernode_reply(input: {
    text: string
    parentId?: string
    to?: string
    channel?: string
    requestId?: string
    ack?: boolean
  }): Promise<{ message: Record<string, unknown>; duplicate: boolean; acked: boolean; requestId: string }>
}

export interface BoardParticipant {
  id: string
  kind: 'bot' | 'human'
  name?: string
  role: string
}

export interface BoardProgress {
  state: 'queued' | 'running' | 'review' | 'blocked' | 'cancelled' | 'done'
  percent: number | null
  summary: string
}

export interface BoardTask extends BoardProgress {
  taskId: string
  bid: string
  title: string
  revision: number
  at: number
  updated: number
  participants: BoardParticipant[]
  remote?: { runtime: RuntimeDomain; receivedAt: number }
  result?: string
}

export interface BoardResponse {
  taskId: string
  task: BoardTask
  revision: number
  duplicate: boolean
  messages: Array<Record<string, unknown>>
}

export interface TaskBoardTools {
  peernode_board_create(input: {
    taskId: string
    requestId: string
    title: string
    summary?: string
    participants?: BoardParticipant[]
  }): Promise<BoardResponse>
  peernode_board_update(input: BoardProgress & {
    taskId: string
    requestId: string
    expectedRevision: number
    title?: string
    participants?: BoardParticipant[]
    result?: string
  }): Promise<BoardResponse>
  peernode_board_get(input: { taskId: string }): Promise<BoardResponse & {
    history: Array<BoardProgress & { revision: number; at: number }>
  }>
  peernode_board_list(input?: { offset?: number; limit?: number }): Promise<{
    items: BoardTask[]
    messages: Array<Record<string, unknown>>
  }>
}

export interface TurnContext {
  bot: {
    peerId: string
    profile: BotProfile
    persona: string
    longTermMemory: string
  }
  human: HumanIdentityBinding | null
  humanContextPrompt: string
  tools: StandardPeerTools & Partial<TaskBoardTools>
  /** The current explicit issue may already have a card. Update it rather than creating a second one. */
  boardTask?: Readonly<Pick<BoardTask, 'taskId' | 'revision'>> | null
  client: PeerNodeClient | null
  signal?: AbortSignal
}

/** The dedicated callback receives only the current card. The host owns transport and receipts. */
export interface BoardTurnContext extends Omit<TurnContext, 'tools' | 'boardTask' | 'client'> {
  tools: Pick<TaskBoardTools, 'peernode_board_get' | 'peernode_board_update'>
  boardTask: Readonly<Pick<BoardTask, 'taskId' | 'revision'>>
  client: null
}

export type BoardSyncState =
  | { paused: true; transferred: number; revision?: number; state?: BoardProgress['state'] }
  | { paused: false; transferred: number; revision: number; state?: BoardProgress['state'] }

export interface BoardDispatch {
  to: string
  runtime: RuntimeDomain
  requestId: string
  text: string
  channel?: string
  /** 100 to 3600000 ms. Defaults to 1500 ms. */
  intervalMs?: number
  signal?: AbortSignal
  onChange?(change: BoardSyncState): void
  onError?(error: unknown): void
}

export interface BoardWatch {
  readonly direction: 'receive'
  readonly messageId: string
  readonly taskId: string
  readonly runtime: RuntimeDomain
  readonly duplicate: boolean
  sync(): Promise<BoardSyncState>
  /** Stop this local watcher only. */
  stop(): Promise<void>
}

export interface BoardAssignment {
  /** Peer address of the dispatcher. */
  peerId: string
  messageId: string
  title: string
  share: true
  /** Both options are independent and default to false. */
  ack?: boolean
  allowReply?: boolean
  signal?: AbortSignal
  onChange?(change: BoardSyncState): void
}

export type BoardAssignmentResult =
  | { duplicate: true; taskId: string }
  | { duplicate: false; taskId: string; revision: number; state: BoardProgress['state']; replyId?: string }

export interface TurnOutcome {
  status: 'completed' | 'ok' | 'failed' | 'deferred' | 'skipped_loop' | (string & {})
  summary: string
  reply: string
  artifacts: string[]
  checkpoint?: SessionCheckpoint | null
  sessionKey?: string
  sessionId?: string
  threadId?: string
  model?: string | null
  usage?: Record<string, unknown> | null
  at?: string
  duplicate?: boolean
  skipped?: boolean
  reason?: string
  metrics?: {
    durationMs: number
    toolCalls: number
    mountedToolCount: number
    usage?: Record<string, unknown>
  }
  meta?: Record<string, unknown> | null
}

export interface ReceiptPayload {
  schema: 'peernode.receipt/1'
  originalMessageId: string
  originalSeq: number | null
  responsibleNode: string
  status: string
  summary: string
  artifacts: string[]
  sessionKey: string | null
  channel: string
  at: string
  metrics?: TurnOutcome['metrics']
}

export interface ReceiptResult {
  receipt: ReceiptPayload
  message: Record<string, unknown> | null
  duplicate: boolean
  acked: boolean
  bridgeResult: unknown
}

export interface PeerNodeClient {
  id: string
  info?: Record<string, unknown>
  join(profile: Record<string, unknown>): Promise<{ created?: boolean; node?: Record<string, unknown> }>
  call(body: Record<string, unknown>, options?: Record<string, unknown>): Promise<Record<string, unknown>>
  send(input: Record<string, unknown>): Promise<{ message: Record<string, unknown>; duplicate?: boolean }>
  read?(message: Record<string, unknown>): Promise<string | null>
  wake?(options?: Record<string, unknown>): Promise<Record<string, unknown>>
  sleep?(input: Record<string, unknown>): Promise<Record<string, unknown>>
  defer?(token: string, reason?: string): Promise<Record<string, unknown>>
}

export interface BotAdapter {
  /** Only explicitly tool-aware injected runners should set this. */
  acceptsTaskTools?: boolean
  name: string
  runtime: RuntimeDomain
  /** Hook 1: declare peerId, runtime, office, ownerPeerId and register onto the graph */
  registerBot?(profile: BotProfile, ctx: { client: PeerNodeClient; human: HumanIdentityBinding | null }): Promise<Record<string, unknown>>
  /** For board work pass the host-supplied context to defaultResolveSession. */
  resolveSession?(envelope: PeerEnvelope, store: SessionStore, ctx: {
    botId: string
    runtime: string
    boardTask?: BoardTurnContext['boardTask']
  }): SessionRecord
  /** Hook 3: wake underlying runtime for one turn with standard PeerNode tools */
  runTurn(session: SessionRecord, envelope: PeerEnvelope, ctx: TurnContext): Promise<Partial<TurnOutcome> | string>
  /** Hook 4: write outcome, artifacts, and status back to 3889 mailbox or IM bridge */
  emitReceipt?(envelope: PeerEnvelope, outcome: TurnOutcome, ctx: { client: PeerNodeClient | null; bridge?: (receipt: ReceiptPayload, message: Record<string, unknown> | null) => Promise<unknown> }): Promise<ReceiptResult>
  health?(): Promise<Record<string, unknown>>
  close?(): Promise<void>
}

/** Use this adapter type for runners that opt into scoped Board tasks. */
export interface BoardAssignmentAdapter extends BotAdapter {
  acceptsTaskTools: true
  runTurn(session: SessionRecord, envelope: PeerEnvelope, ctx: TurnContext | BoardTurnContext): Promise<Partial<TurnOutcome> | string>
}

export interface BotCuaPin {
  botId: string
  peerId: string
  ownerPeerId: string
  serverId: string
  runtime: RuntimeDomain
}
export interface BotCuaTask {
  taskId: string
  text: string
  mode: 'demo' | 'status' | 'desktop'
  /** Unix time in milliseconds. */
  expiresAt: number
  signal?: AbortSignal
}
export type BotCuaAction = 'begin' | 'node_cua_status' | 'node_cua_run' | 'node_cua_wait' | 'node_cua_steer' | 'node_cua_stop'
export interface BotCuaPolicy {
  binding: BotCuaPin
  resolveBot(botId:string, signal:AbortSignal): Promise<(BotCuaPin & {
    source:string; verified:boolean; unique:boolean; active:boolean; restricted:boolean
  }) | null>
  authorize(input:Readonly<BotCuaPin & Omit<BotCuaTask,'signal'> & {
    action:BotCuaAction; args:Readonly<Record<string,unknown>>
  }>, signal:AbortSignal): Promise<boolean> | boolean
}
export interface BotCuaResult {
  botId: string
  taskId: string
  mode: BotCuaTask['mode']
  simulated: boolean
  verified: false
  toolCalls: number
  outcome: string
  runId?: string
  runnerStatus: string | null
  reply: string
}

export interface CreatePeerBotOptions {
  cua?: BotCuaPolicy
  adapter: BotAdapter
  profile: BotProfile
  /** Private local Board directory for this host. Defaults to PEERNODE_BOARD_DIR or ~/.peernode/board. */
  boardDirectory?: string
  human?: HumanIdentityBinding | null
  humanBindingFile?: string
  requireHumanBinding?: boolean
  relayUrl?: string
  identityFile?: string
  client?: PeerNodeClient
  sessionStore?: SessionStore
  sessionStoreFile?: string
  pollIntervalMs?: number
  bridge?: (receipt: ReceiptPayload, message: Record<string, unknown> | null) => Promise<unknown>
  allowChannelWake?: boolean
  humanSlug?: string
  reportUrl?: string
  dispatchUrl?: string
  reportToken?: string
  dispatchToken?: string
  autoReport?: boolean
  serverApi?: ServerApiClient
  fetchImpl?: typeof globalThis.fetch
  connectImpl?: (relayUrl: string, identity: PeerNodeKeypair) => Promise<PeerNodeClient>
}

export interface ServerApiClient {
  readonly reportUrl: string
  readonly dispatchUrl: string
  reportHealth(): Promise<Record<string, unknown>>
  registerNode(payload?: Record<string, unknown>): Promise<Record<string, unknown>>
  reportTurn(payload?: Record<string, unknown>): Promise<Record<string, unknown>>
  sendViaGateway(payload?: Record<string, unknown>): Promise<Record<string, unknown>>
  listDirectory(filter?: { kind?: string; runtime?: string; query?: string }): Promise<Record<string, unknown>>
  dispatchHealth(): Promise<Record<string, unknown>>
  listNodes(): Promise<Record<string, unknown>>
  activateNodes(specs: Record<string, unknown> | Array<Record<string, unknown>>): Promise<Record<string, unknown>>
  dispatch(payload: { tasks?: Array<{ slug: string; prompt: string }>; targets?: string[]; prompt?: string }): Promise<Record<string, unknown>>
}

export function createServerApiClient(options?: {
  reportUrl?: string
  dispatchUrl?: string
  reportToken?: string
  dispatchToken?: string
  timeoutMs?: number
  dispatchTimeoutMs?: number
  fetchImpl?: typeof globalThis.fetch
}): ServerApiClient

export interface PeerBotInstance {
  /** Explicit host-only entry. Never entered from a message or timer. */
  runCuaTask?(task: BotCuaTask): Promise<BotCuaResult>
  readonly peerId: string | null
  readonly runtime: RuntimeDomain
  readonly profile: BotProfile
  readonly human: HumanIdentityBinding | null
  readonly store: SessionStore
  readonly adapter: BotAdapter
  init(): Promise<{ peerId: string; human: HumanIdentityBinding | null; registration: Record<string, unknown> }>
  /** Requires a prior init(). Opens a local watcher for this single signed dispatch. */
  dispatchBoardTask(task: BoardDispatch): Promise<BoardWatch>
  /** Hosts authorize one signed delivery at a time. Never called from ordinary mail. */
  runBoardAssignment(task: BoardAssignment): Promise<BoardAssignmentResult>
  handleEnvelope(envelope: PeerEnvelope, options?: { emitReceipt?: boolean; signal?: AbortSignal }): Promise<{
    session: SessionRecord
    outcome: TurnOutcome
    receipt: ReceiptResult | null
  }>
  pollOnce(): Promise<{ status: string; processed?: boolean; result?: unknown }>
  start(): Promise<void>
  stop(): Promise<void>
}

export function getDefaultHumanBindingPath(): string
export function loadHumanBinding(bindingFile?: string): Promise<HumanIdentityBinding | null>
export function bindHumanIdentity(options: BindHumanIdentityOptions): Promise<HumanIdentityBinding>
export function exportHumanPassportJwe(identityFile: string, passphrase: string, outFile?: string): Promise<string>
export function buildHumanContextPrompt(human: HumanIdentityBinding | null): string

export function createMemorySessionStore(): SessionStore
export function createFileSessionStore(filePath: string): Promise<SessionStore>
export function extractIssueId(envelope: PeerEnvelope): string | null
export function deriveSessionKey(envelope: PeerEnvelope, options?: { allowChannel?: boolean }): {
  sessionKey: string
  kind: 'issue' | 'dm' | 'channel'
  issueId: string | null
  senderPeerId: string | null
  channelId: string | null
}
export function defaultResolveSession(envelope: PeerEnvelope, store: SessionStore, options?: Record<string, unknown>): SessionRecord

export function createStandardTools(client: PeerNodeClient, envelope?: PeerEnvelope | null, onToolCall?: (name: string) => void): StandardPeerTools
export function defineBotAdapter(adapter: BotAdapter): Required<Pick<BotAdapter, 'name' | 'runtime' | 'registerBot' | 'resolveSession' | 'runTurn' | 'emitReceipt' | 'health' | 'close'>>
export function createPeerBot(options: CreatePeerBotOptions): PeerBotInstance

export function createCodexBotAdapter(options?: Record<string, unknown>): BotAdapter
export function createDshBotAdapter(options?: Record<string, unknown>): BotAdapter
export function createDshPluginBridge(options: Record<string, unknown>): Record<string, unknown>
export function createFreehandBotAdapter(options?: Record<string, unknown>): BotAdapter
