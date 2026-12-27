import type {
  ApprovalLog,
  AnalysisResult,
  Attachment,
  DraftMethodContent,
  DraftTreeNode,
  CheckFinding,
  Conversation,
  Entry,
  Health,
  HistoryEvent,
  Message,
  MethodContent,
  MethodNode,
  NodeSnapshot,
  NodeVersion,
  Proposal,
  ProposalAction,
  SourceReference,
  TreeDraft,
} from './types'
import { searchApproved, sourceReference } from './staticRetrieval'

const DB_NAME = 'personal-methodology-vault'
const DB_STORE = 'app'
const STATE_KEY = 'state-v1'
const SYNC_KEY = 'sync-v1'
const DEFAULT_SYNC_ENDPOINT = 'https://method-vault-sync.pages.dev'

export class StaticHttpError extends Error {
  status: number
  data: unknown

  constructor(message: string, status = 400, data: unknown = { error: message }) {
    super(message)
    this.name = 'StaticHttpError'
    this.status = status
    this.data = data
  }
}

type StoredNode = Omit<MethodNode, 'path'>
type ModelMode = 'auto' | 'demo' | 'deepseek'
type ModelSettings = {
  mode: ModelMode
  apiKey: string
  model: string
  baseUrl: string
}

type StaticState = {
  schema: 2
  nodes: StoredNode[]
  nodeVersions: NodeVersion[]
  conversations: Conversation[]
  messages: Message[]
  proposals: Proposal[]
  approvalLogs: ApprovalLog[]
  events: HistoryEvent[]
  attachments: Attachment[]
  treeDrafts: TreeDraft[]
  model: ModelSettings
}

type SyncSettings = {
  endpoint: string
  deviceId: string
  deviceToken: string
  deviceName: string
  lastRevision: number
  lastSyncAt: string | null
  dirty: boolean
  syncedFiles: string[]
}

const EMPTY_CONTENT: MethodContent = {
  whenToUse: '',
  coreLogic: '',
  steps: [],
  pitfalls: [],
  checks: [],
  examples: [],
}

const uid = (prefix: string) => `${prefix}${crypto.randomUUID()}`
const now = () => new Date().toISOString()
const clone = <T>(value: T): T => structuredClone(value)

function defaultState(): StaticState {
  return {
    schema: 2,
    nodes: [],
    nodeVersions: [],
    conversations: [],
    messages: [],
    proposals: [],
    approvalLogs: [],
    events: [],
    attachments: [],
    treeDrafts: [],
    model: {
      mode: 'auto',
      apiKey: '',
      model: 'deepseek-flash',
      baseUrl: 'https://api.deepseek.com',
    },
  }
}

let statePromise: Promise<StaticState> | null = null
let dbPromise: Promise<IDBDatabase> | null = null
let syncPromise: Promise<SyncSettings> | null = null
let syncTimer: ReturnType<typeof setTimeout> | null = null
let syncRunning: Promise<void> | null = null
let autoSyncStarted = false

function openDatabase() {
  if (!dbPromise) {
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 2)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE)
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files')
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error || new Error('无法打开浏览器本地数据库'))
    })
  }
  return dbPromise
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(key)
    request.onsuccess = () => resolve(request.result as T | undefined)
    request.onerror = () => reject(request.error)
  })
}

async function idbPut(key: string, value: unknown) {
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(value, key)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

async function idbPutFile(id: string, file: Blob) {
  const db = await openDatabase()
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction('files', 'readwrite').objectStore('files').put(file, id)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

async function idbGetFile(id: string) {
  const db = await openDatabase()
  return new Promise<Blob | undefined>((resolve, reject) => {
    const request = db.transaction('files', 'readonly').objectStore('files').get(id)
    request.onsuccess = () => resolve(request.result as Blob | undefined)
    request.onerror = () => reject(request.error)
  })
}

async function getState() {
  if (!statePromise) {
    statePromise = idbGet<StaticState>(STATE_KEY).then((saved) => {
      const initial = defaultState()
      if (!saved) return initial
      return {
        ...initial,
        ...saved,
        schema: 2,
        attachments: saved.attachments || [],
        treeDrafts: saved.treeDrafts || [],
        model: {
          ...initial.model,
          ...saved.model,
          model:
            saved.model?.model === 'deepseek-chat'
              ? 'deepseek-flash'
              : saved.model?.model || 'deepseek-flash',
        },
      }
    })
    void statePromise.then(async () => {
      const settings = await getSyncSettings()
      if (settings.deviceToken) {
        startAutoSync()
        scheduleSync(50)
      }
    })
  }
  return statePromise
}

async function persist(state: StaticState) {
  await idbPut(STATE_KEY, state)
  void markSyncDirty()
}

function defaultSyncSettings(): SyncSettings {
  return {
    endpoint: DEFAULT_SYNC_ENDPOINT,
    deviceId: '',
    deviceToken: '',
    deviceName: '',
    lastRevision: 0,
    lastSyncAt: null,
    dirty: false,
    syncedFiles: [],
  }
}

async function getSyncSettings() {
  if (!syncPromise) {
    syncPromise = idbGet<SyncSettings>(SYNC_KEY).then((saved) => ({
      ...defaultSyncSettings(),
      ...(saved || {}),
    }))
  }
  return syncPromise
}

async function saveSyncSettings(settings: SyncSettings) {
  syncPromise = Promise.resolve(settings)
  await idbPut(SYNC_KEY, settings)
}

async function markSyncDirty() {
  const settings = await getSyncSettings()
  if (!settings.deviceToken) return
  settings.dirty = true
  await saveSyncSettings(settings)
  scheduleSync()
}

function scheduleSync(delay = 900) {
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = null
    void syncNow().then(() => window.dispatchEvent(new Event('method-vault-sync')))
  }, delay)
}

function startAutoSync() {
  if (autoSyncStarted || typeof window === 'undefined') return
  autoSyncStarted = true
  const pull = () => {
    if (document.visibilityState !== 'visible' || syncRunning) return
    void syncNow()
      .then(() => window.dispatchEvent(new Event('method-vault-sync')))
      .catch(() => undefined)
  }
  window.setInterval(pull, 10000)
  window.addEventListener('focus', pull)
  document.addEventListener('visibilitychange', pull)
}

function mergeRecords<T extends { id: string }>(
  local: T[] = [],
  remote: T[] = [],
  field: keyof T,
) {
  const merged = new Map<string, T>()
  for (const item of remote) merged.set(item.id, item)
  for (const item of local) {
    const existing = merged.get(item.id)
    if (!existing) {
      merged.set(item.id, item)
      continue
    }
    const localValue = String(item[field] || '')
    const remoteValue = String(existing[field] || '')
    if (localValue >= remoteValue) merged.set(item.id, item)
  }
  return [...merged.values()]
}

function mergeVaultStates(local: StaticState, remote: StaticState): StaticState {
  return {
    schema: 2,
    nodes: mergeRecords(local.nodes, remote.nodes, 'updatedAt'),
    nodeVersions: mergeRecords(local.nodeVersions, remote.nodeVersions, 'createdAt'),
    conversations: mergeRecords(local.conversations, remote.conversations, 'updatedAt'),
    messages: mergeRecords(local.messages, remote.messages, 'createdAt'),
    proposals: mergeRecords(local.proposals, remote.proposals, 'updatedAt'),
    approvalLogs: mergeRecords(local.approvalLogs, remote.approvalLogs, 'createdAt'),
    events: mergeRecords(local.events, remote.events, 'createdAt'),
    attachments: mergeRecords(local.attachments, remote.attachments, 'importedAt'),
    treeDrafts: mergeRecords(local.treeDrafts, remote.treeDrafts, 'updatedAt'),
    // The DeepSeek key is device-local and is never uploaded or merged.
    model: {
      ...remote.model,
      ...local.model,
      apiKey: local.model.apiKey,
    },
  }
}

function cloudState(state: StaticState) {
  return {
    ...state,
    model: { ...state.model, apiKey: '' },
  }
}

function replaceState(target: StaticState, source: StaticState) {
  Object.assign(target, clone(source))
}

async function syncRequest(
  settings: SyncSettings,
  path: string,
  init: RequestInit = {},
  token = settings.deviceToken,
) {
  const response = await fetch(`${settings.endpoint.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: {
      ...(init.body instanceof ArrayBuffer || init.body instanceof Blob
        ? {}
        : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const requestError = new StaticHttpError(data.error || `同步服务错误（${response.status}）`, response.status, data)
    throw requestError
  }
  return data
}

async function downloadMissingFiles(
  state: StaticState,
  settings: SyncSettings,
  localSync: SyncSettings,
) {
  const remote = await syncRequest(settings, '/v1/files')
  const remoteIds = new Set<string>(remote.files || [])
  for (const attachment of state.attachments) {
    if (await idbGetFile(attachment.id)) continue
    if (!remoteIds.has(attachment.id)) continue
    const response = await fetch(
      `${settings.endpoint.replace(/\/+$/, '')}/v1/files/${encodeURIComponent(attachment.id)}`,
      { headers: { Authorization: `Bearer ${settings.deviceToken}` } },
    )
    if (response.ok) await idbPutFile(attachment.id, await response.blob())
  }
  localSync.syncedFiles = [...remoteIds]
}

async function uploadMissingFiles(state: StaticState, settings: SyncSettings) {
  const uploaded = new Set(settings.syncedFiles)
  for (const attachment of state.attachments) {
    if (uploaded.has(attachment.id)) continue
    const blob = await idbGetFile(attachment.id)
    if (!blob) continue
    await syncRequest(
      settings,
      `/v1/files/${encodeURIComponent(attachment.id)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': attachment.mime || 'application/pdf' },
        body: blob,
      },
    )
    uploaded.add(attachment.id)
  }
  settings.syncedFiles = [...uploaded]
}

async function syncNow() {
  if (syncRunning) return syncRunning
  syncRunning = (async () => {
    const settings = await getSyncSettings()
    if (!settings.deviceToken) return
    const state = await getState()
    let changedRemotely = false
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const pulled = await syncRequest(
        settings,
        `/v1/sync/pull?after=${settings.lastRevision}`,
      )
      if (pulled.changed && pulled.state) {
        const merged = mergeVaultStates(state, pulled.state as StaticState)
        replaceState(state, merged)
        await idbPut(STATE_KEY, state)
        changedRemotely = true
      }
      const revision = Number(pulled.revision || settings.lastRevision || 0)
      if (!settings.dirty && revision === settings.lastRevision) {
        settings.lastSyncAt = new Date().toISOString()
        await saveSyncSettings(settings)
        break
      }
      try {
        await uploadMissingFiles(state, settings)
        const pushed = await syncRequest(settings, '/v1/sync/push', {
          method: 'POST',
          body: JSON.stringify({
            baseRevision: revision,
            state: cloudState(state),
          }),
        })
        settings.lastRevision = Number(pushed.revision)
        settings.dirty = false
        settings.lastSyncAt = new Date().toISOString()
        await saveSyncSettings(settings)
        break
      } catch (cause) {
        if (cause instanceof StaticHttpError && cause.status === 409) continue
        throw cause
      }
    }
    await downloadMissingFiles(state, settings, settings)
    await saveSyncSettings(settings)
    if (changedRemotely) await idbPut(STATE_KEY, state)
  })()
  try {
    await syncRunning
  } finally {
    syncRunning = null
  }
}

function asString(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeEntries(value: unknown, allowRequired = false): Entry[] {
  if (!Array.isArray(value)) return []
  const result: Entry[] = []
  for (const item of value) {
    const text = typeof item === 'string' ? item.trim() : asString((item as Entry)?.text)
    if (!text) continue
    const entry: Entry = {
      id: asString((item as Entry)?.id) || uid('item_'),
      text: text.slice(0, 5000),
    }
    if (allowRequired) entry.required = (item as Entry)?.required !== false
    result.push(entry)
  }
  return result
}

function normalizeContent(value: unknown): MethodContent {
  const input = (value && typeof value === 'object' ? value : {}) as Partial<MethodContent>
  return {
    whenToUse: asString(input.whenToUse).slice(0, 5000),
    coreLogic: asString(input.coreLogic).slice(0, 10000),
    steps: normalizeEntries(input.steps),
    pitfalls: normalizeEntries(input.pitfalls),
    checks: normalizeEntries(input.checks, true),
    examples: normalizeEntries(input.examples),
  }
}

function activeStoredNodes(state: StaticState) {
  return state.nodes.filter((node) => node.status === 'active')
}

function getNodePath(state: StaticState, id: string) {
  const path: Array<{ id: string; title: string }> = []
  const seen = new Set<string>()
  let current = state.nodes.find((node) => node.id === id)
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    path.unshift({ id: current.id, title: current.title })
    current = current.parentId
      ? state.nodes.find((node) => node.id === current?.parentId)
      : undefined
  }
  return path
}

function currentVersion(state: StaticState, nodeId: string) {
  return state.nodeVersions
    .filter((item) => item.nodeId === nodeId)
    .reduce((max, item) => Math.max(max, item.version), 0)
}

function serializeNode(state: StaticState, row: StoredNode): MethodNode {
  return {
    ...clone(row),
    path: getNodePath(state, row.id),
    version: currentVersion(state, row.id),
  }
}

function activeMethods(state: StaticState) {
  return activeStoredNodes(state)
    .map((node) => serializeNode(state, node))
    .sort(
      (a, b) =>
        (a.parentId || '').localeCompare(b.parentId || '') ||
        a.position - b.position ||
        a.createdAt.localeCompare(b.createdAt),
    )
}

function getNode(state: StaticState, id: string | null | undefined) {
  if (!id) return null
  const row = state.nodes.find((node) => node.id === id && node.status === 'active')
  return row ? serializeNode(state, row) : null
}

function nodeSnapshot(node: MethodNode): NodeSnapshot {
  return {
    title: node.title,
    parent_id: node.parentId,
    position: node.position,
    content: clone(node.content),
  }
}

function addVersion(
  state: StaticState,
  nodeId: string,
  changeType: string,
  reason: string,
) {
  const node = getNode(state, nodeId)
  if (!node) return
  state.nodeVersions.push({
    id: uid('ver_'),
    nodeId,
    version: currentVersion(state, nodeId) + 1,
    snapshot: clone(node),
    changeType,
    reason,
    createdAt: now(),
  })
}

function addEvent(
  state: StaticState,
  event: Omit<HistoryEvent, 'id' | 'createdAt'>,
) {
  const item: HistoryEvent = { ...event, id: uid('evt_'), createdAt: now() }
  state.events.unshift(item)
  return item
}

function addMessage(
  state: StaticState,
  conversationId: string,
  role: Message['role'],
  content: string,
  metadata: Message['metadata'] = {},
) {
  const message: Message = {
    id: uid('msg_'),
    conversationId,
    role,
    content,
    metadata,
    createdAt: now(),
  }
  state.messages.push(message)
  const conversation = state.conversations.find((item) => item.id === conversationId)
  if (conversation) conversation.updatedAt = message.createdAt
  return message
}

function conversationMessageList(state: StaticState, conversationId: string, limit = 100) {
  return state.messages
    .filter((item) => item.conversationId === conversationId)
    .slice(-limit)
}

function findProposal(state: StaticState, id: string) {
  return state.proposals.find((item) => item.id === id) || null
}

function proposalContext(state: StaticState, proposal: Proposal | null) {
  if (!proposal) return null
  const target = getNode(state, proposal.targetNodeId)
  const destinationId = proposal.after?.parent_id
  const destination =
    destinationId && !destinationId.startsWith('@proposal:')
      ? getNode(state, destinationId)
      : null
  return {
    ...clone(proposal),
    targetPath: target?.path || proposal.before?.path || [],
    destinationPath: destination?.path || [],
    dependencies: proposal.dependsOn
      .map((id) => findProposal(state, id))
      .filter(Boolean)
      .map((item) => ({
        id: item!.id,
        title: item!.title,
        status: item!.status,
        resultNodeId: item!.resultNodeId,
        afterTitle: item!.after?.title,
      })),
  }
}

function mergeContent(base: MethodContent, patch: unknown): MethodContent {
  if (!patch || typeof patch !== 'object') return normalizeContent(base)
  const input = patch as Partial<MethodContent>
  return normalizeContent({
    whenToUse: Object.hasOwn(input, 'whenToUse') ? input.whenToUse : base.whenToUse,
    coreLogic: Object.hasOwn(input, 'coreLogic') ? input.coreLogic : base.coreLogic,
    steps: Object.hasOwn(input, 'steps') ? input.steps : base.steps,
    pitfalls: Object.hasOwn(input, 'pitfalls') ? input.pitfalls : base.pitfalls,
    checks: Object.hasOwn(input, 'checks') ? input.checks : base.checks,
    examples: Object.hasOwn(input, 'examples') ? input.examples : base.examples,
  })
}

function prepareProposal(
  state: StaticState,
  raw: Record<string, any>,
  index: number,
): Omit<Proposal, 'id' | 'conversationId' | 'status' | 'dependsOn' | 'resultNodeId' | 'replacesProposalId' | 'revision' | 'createdAt' | 'updatedAt' | 'decidedAt'> | null {
  const action = asString(raw?.action).toLowerCase() as ProposalAction
  if (!['create', 'update', 'move', 'delete', 'merge'].includes(action)) return null
  const title = asString(raw.title).slice(0, 160) || `建议 ${index + 1}`
  const rationale =
    asString(raw.rationale).slice(0, 4000) ||
    '为了让这条内容以后更容易被找回来。'
  const rawReview =
    raw.review && typeof raw.review === 'object' ? (raw.review as Record<string, any>) : {}
  const review = raw.review
    ? {
        understood: asString(rawReview.understood),
        corrections: Array.isArray(rawReview.corrections)
          ? rawReview.corrections.map(asString).filter(Boolean)
          : [],
        supplements: Array.isArray(rawReview.supplements)
          ? rawReview.supplements.map(asString).filter(Boolean)
          : [],
        uncertainties: Array.isArray(rawReview.uncertainties)
          ? rawReview.uncertainties.map(asString).filter(Boolean)
          : [],
      }
    : undefined
  const rawAfter =
    raw.after && typeof raw.after === 'object' ? (raw.after as Record<string, any>) : {}
  const targetNodeId = asString(raw.targetNodeId || raw.target_node_id) || null

  if (action === 'create') {
    const desiredTitle = asString(rawAfter.title || raw.nodeTitle).slice(0, 200)
    if (!desiredTitle) return null
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId: null,
      before: null,
      after: {
        title: desiredTitle,
        parent_id: asString(rawAfter.parent_id ?? raw.parentId ?? raw.parent_id) || null,
        ...(Number.isFinite(rawAfter.position) ? { position: rawAfter.position } : {}),
        content: normalizeContent(rawAfter.content || raw.content),
      },
      tempKey: raw.tempKey ? asString(raw.tempKey).slice(0, 80) : null,
    }
  }

  const target = getNode(state, targetNodeId)
  if (!target) return null
  const before = nodeSnapshot(target)
  if (action === 'update') {
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId,
      before,
      after: {
        title: asString(rawAfter.title).slice(0, 200) || target.title,
        parent_id: Object.hasOwn(rawAfter, 'parent_id')
          ? rawAfter.parent_id
          : Object.hasOwn(raw, 'parentId')
            ? raw.parentId
            : target.parentId,
        position: Number.isFinite(rawAfter.position)
          ? rawAfter.position
          : target.position,
        content: mergeContent(target.content, rawAfter.content || raw.content),
      },
      tempKey: null,
    }
  }
  if (action === 'move') {
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId,
      before,
      after: {
        ...before,
        parent_id: Object.hasOwn(rawAfter, 'parent_id')
          ? rawAfter.parent_id
          : Object.hasOwn(raw, 'parentId')
            ? raw.parentId
            : target.parentId,
        position: Number.isFinite(rawAfter.position)
          ? rawAfter.position
          : Number.isFinite(raw.position)
            ? raw.position
            : target.position,
      },
      tempKey: null,
    }
  }
  if (action === 'delete') {
    return {
      action,
      title,
      rationale,
      review,
      targetNodeId,
      before,
      after: { ...before, status: 'trashed' },
      tempKey: null,
    }
  }
  const sourceNodeId = asString(
    raw.sourceNodeId || raw.source_node_id || rawAfter.source_node_id,
  )
  const source = getNode(state, sourceNodeId)
  if (!source) return null
  return {
    action: 'merge',
    title,
    rationale,
      review,
    targetNodeId,
    before,
    after: {
      ...before,
      source_node_id: source.id,
      source_title: source.title,
    },
    tempKey: null,
  }
}

function createProposalBatch(
  state: StaticState,
  conversationId: string,
  rawProposals: unknown[],
  replacesProposalId: string | null = null,
) {
  const prepared = rawProposals
    .map((raw, index) => prepareProposal(state, raw as Record<string, any>, index))
    .filter(Boolean) as Array<ReturnType<typeof prepareProposal> & object>
  const inserted: Proposal[] = prepared.map((preparedProposal) => {
    const timestamp = now()
    return {
      ...clone(preparedProposal),
      id: uid('prop_'),
      conversationId,
      status: 'pending',
      dependsOn: [],
      resultNodeId: null,
      replacesProposalId,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      decidedAt: null,
    } as Proposal
  })
  const tempMap = new Map(
    inserted.filter((item) => item.tempKey).map((item) => [item.tempKey!, item.id]),
  )
  for (const proposal of inserted) {
    const parentRef = proposal.after.parent_id
    if (parentRef?.startsWith('@proposal:')) {
      const dependency = tempMap.get(parentRef.slice('@proposal:'.length))
      if (dependency && dependency !== proposal.id) proposal.dependsOn = [dependency]
    }
  }
  state.proposals.push(...inserted)
  return inserted
}

function updateProposalState(
  state: StaticState,
  id: string,
  patch: { title?: string; rationale?: string; after?: NodeSnapshot },
) {
  const proposal = findProposal(state, id)
  if (!proposal) throw new StaticHttpError('提案不存在', 404)
  if (proposal.status !== 'pending') throw new StaticHttpError('只有待审批提案可以修改')
  const previous = clone(proposal.after)
  if (patch.title) proposal.title = patch.title.trim()
  if (typeof patch.rationale === 'string') proposal.rationale = patch.rationale.trim()
  if (patch.after) proposal.after = clone(patch.after)
  if (proposal.action === 'create') {
    proposal.after.content = normalizeContent(proposal.after.content)
    if (!asString(proposal.after.title)) throw new StaticHttpError('方法标题不能为空')
  }
  const parentRef = proposal.after.parent_id
  proposal.dependsOn = []
  if (parentRef?.startsWith('@proposal:')) {
    const key = parentRef.slice('@proposal:'.length)
    const dependency = state.proposals.find(
      (item) =>
        item.conversationId === proposal.conversationId &&
        item.tempKey === key &&
        item.id !== proposal.id,
    )
    if (dependency) proposal.dependsOn = [dependency.id]
  }
  proposal.revision += 1
  proposal.updatedAt = now()
  addEvent(state, {
    type: 'proposal_edited',
    category: 'change',
    summary: `修改了待审批提案「${proposal.title}」`,
    detail: {
      proposalId: proposal.id,
      action: proposal.action,
      before: previous,
      after: proposal.after,
      rationale: proposal.rationale,
    },
    conversationId: proposal.conversationId,
    proposalId: proposal.id,
    nodeId: null,
  })
  return proposal
}

function nextPosition(state: StaticState, parentId: string | null) {
  return (
    activeStoredNodes(state)
      .filter((node) => node.parentId === parentId)
      .reduce((max, node) => Math.max(max, node.position), -1) + 1
  )
}

function resolveParentId(
  state: StaticState,
  parentId: string | null | undefined,
  owner: Proposal,
) {
  if (!parentId) return null
  if (parentId.startsWith('@proposal:')) {
    const key = parentId.slice('@proposal:'.length)
    const dependency = owner.dependsOn
      .map((id) => findProposal(state, id))
      .find(
        (item) =>
          item?.tempKey === key &&
          item.status === 'approved' &&
          Boolean(item.resultNodeId),
      )
    if (!dependency?.resultNodeId) {
      throw new StaticHttpError('它依赖的新分支还没有批准，请先批准前置提案。', 409)
    }
    return dependency.resultNodeId
  }
  if (!getNode(state, parentId)) {
    throw new StaticHttpError('目标所属位置已经不存在，请重新选择位置。', 409)
  }
  return parentId
}

function subtreeIds(state: StaticState, rootId: string) {
  const ids = [rootId]
  const visit = (parentId: string) => {
    for (const child of activeStoredNodes(state).filter(
      (node) => node.parentId === parentId,
    )) {
      ids.push(child.id)
      visit(child.id)
    }
  }
  visit(rootId)
  return ids
}

function approveProposalState(state: StaticState, id: string) {
  const proposal = findProposal(state, id)
  if (!proposal) throw new StaticHttpError('提案不存在', 404)
  if (proposal.status !== 'pending') throw new StaticHttpError('这条提案已经处理过了')
  for (const dependencyId of proposal.dependsOn) {
    const dependency = findProposal(state, dependencyId)
    if (!dependency || dependency.status !== 'approved' || !dependency.resultNodeId) {
      throw new StaticHttpError('它依赖的新分支还没有批准，请先批准前置提案。', 409)
    }
  }
  const timestamp = now()
  let resultNodeId = proposal.targetNodeId
  const after = proposal.after

  if (proposal.action === 'create') {
    const parentId = resolveParentId(state, after.parent_id, proposal)
    const node: StoredNode = {
      id: uid('node_'),
      parentId,
      position: Number.isFinite(after.position)
        ? after.position!
        : nextPosition(state, parentId),
      title: asString(after.title) || '未命名方法',
      content: normalizeContent(after.content || EMPTY_CONTENT),
      status: 'active',
      createdAt: timestamp,
      updatedAt: timestamp,
      version: 0,
    }
    state.nodes.push(node)
    resultNodeId = node.id
    addVersion(state, node.id, 'create', proposal.rationale)
  } else if (proposal.action === 'update') {
    const row = state.nodes.find((node) => node.id === resultNodeId && node.status === 'active')
    if (!row) throw new StaticHttpError('要修改的方法不存在')
    const parentId = resolveParentId(
      state,
      Object.hasOwn(after, 'parent_id') ? after.parent_id : row.parentId,
      proposal,
    )
    if (parentId && subtreeIds(state, row.id).includes(parentId)) {
      throw new StaticHttpError('不能把一个方法放到它自己的下级。')
    }
    row.title = asString(after.title) || row.title
    row.parentId = parentId
    row.position = Number.isFinite(after.position) ? after.position! : row.position
    row.content = normalizeContent(after.content || row.content)
    row.updatedAt = timestamp
    addVersion(state, row.id, 'update', proposal.rationale)
  } else if (proposal.action === 'move') {
    const row = state.nodes.find((node) => node.id === resultNodeId && node.status === 'active')
    if (!row) throw new StaticHttpError('要移动的方法不存在')
    const parentId = resolveParentId(state, after.parent_id, proposal)
    if (parentId && subtreeIds(state, row.id).includes(parentId)) {
      throw new StaticHttpError('不能把一个方法移动到它自己的下级。')
    }
    row.parentId = parentId
    row.position = Number.isFinite(after.position)
      ? after.position!
      : nextPosition(state, parentId)
    row.updatedAt = timestamp
    addVersion(state, row.id, 'move', proposal.rationale)
  } else if (proposal.action === 'delete') {
    if (!resultNodeId) throw new StaticHttpError('要删除的方法不存在')
    for (const nodeId of subtreeIds(state, resultNodeId)) {
      const row = state.nodes.find((node) => node.id === nodeId)
      if (!row) continue
      row.status = 'trashed'
      row.updatedAt = timestamp
      addVersion(state, row.id, 'delete', proposal.rationale)
    }
  } else if (proposal.action === 'merge') {
    const sourceId = after.source_node_id
    const target = state.nodes.find((node) => node.id === resultNodeId && node.status === 'active')
    const source = state.nodes.find((node) => node.id === sourceId && node.status === 'active')
    if (!target || !source || !sourceId) throw new StaticHttpError('合并涉及的来源或目标已经不存在')
    const mergeUnique = (base: Entry[], incoming: Entry[]) => {
      const texts = new Set(base.map((item) => item.text))
      return [...base, ...incoming.filter((item) => !texts.has(item.text))]
    }
    target.content = {
      whenToUse: target.content.whenToUse || source.content.whenToUse,
      coreLogic: target.content.coreLogic || source.content.coreLogic,
      steps: mergeUnique(target.content.steps, source.content.steps),
      pitfalls: mergeUnique(target.content.pitfalls, source.content.pitfalls),
      checks: mergeUnique(target.content.checks, source.content.checks),
      examples: mergeUnique(target.content.examples, source.content.examples),
    }
    target.updatedAt = timestamp
    addVersion(state, target.id, 'merge-in', `合并自「${source.title}」`)
    for (const nodeId of subtreeIds(state, source.id)) {
      const row = state.nodes.find((node) => node.id === nodeId)
      if (!row) continue
      row.status = 'trashed'
      row.updatedAt = timestamp
      addVersion(state, row.id, 'merge-out', `合并至「${target.title}」`)
    }
  }

  proposal.status = 'approved'
  proposal.resultNodeId = resultNodeId
  proposal.decidedAt = timestamp
  proposal.updatedAt = timestamp
  const snapshot = {
    proposal: clone(proposal),
    resultNodeId,
    resultNode: resultNodeId ? getNode(state, resultNodeId) : null,
  }
  state.approvalLogs.unshift({
    id: uid('approval_'),
    proposalId: proposal.id,
    decision: 'approved',
    note: '',
    snapshot,
    createdAt: timestamp,
    proposal: proposalContext(state, proposal),
  } as ApprovalLog)
  addEvent(state, {
    type: 'proposal_approved',
    category: 'approval',
    summary: `批准并写入「${proposal.title}」`,
    detail: {
      proposalId: proposal.id,
      action: proposal.action,
      before: proposal.before,
      after: proposal.after,
      rationale: proposal.rationale,
      resultNodeId,
      resultPath: resultNodeId ? getNodePath(state, resultNodeId) : [],
    },
    conversationId: proposal.conversationId,
    proposalId: proposal.id,
    nodeId: resultNodeId,
  })
  return proposal
}

function rejectProposalState(state: StaticState, id: string, feedback: string) {
  const proposal = findProposal(state, id)
  if (!proposal) throw new StaticHttpError('提案不存在', 404)
  if (proposal.status !== 'pending') throw new StaticHttpError('这条提案已经处理过了')
  const note = asString(feedback)
  if (!note) throw new StaticHttpError('请写下哪里需要修改，AI 会根据这段意见继续调整。')
  const timestamp = now()
  proposal.status = 'rejected'
  proposal.decidedAt = timestamp
  proposal.updatedAt = timestamp
  state.approvalLogs.unshift({
    id: uid('approval_'),
    proposalId: proposal.id,
    decision: 'rejected',
    note,
    snapshot: { proposal: clone(proposal) },
    createdAt: timestamp,
    proposal: proposalContext(state, proposal),
  } as ApprovalLog)
  addEvent(state, {
    type: 'proposal_rejected',
    category: 'approval',
    summary: `退回「${proposal.title}」继续修改`,
    detail: {
      proposalId: proposal.id,
      action: proposal.action,
      feedback: note,
      before: proposal.before,
      after: proposal.after,
      rationale: proposal.rationale,
    },
    conversationId: proposal.conversationId,
    proposalId: proposal.id,
    nodeId: null,
  })
  return proposal
}

function configuredAi(state: StaticState) {
  const settings = state.model
  const hasKey = Boolean(settings.apiKey.trim())
  const resolved =
    settings.mode === 'demo' ? 'demo' : hasKey ? 'deepseek' : 'unconfigured'
  return {
    mode: resolved as 'demo' | 'deepseek' | 'unconfigured',
    preference: settings.mode,
    configured: hasKey,
    label:
      resolved === 'demo'
        ? '演示规则 · 非模型'
        : hasKey
          ? `DeepSeek ${settings.model.includes('flash') ? 'Flash' : settings.model}`
          : 'DeepSeek 尚未配置',
    model: settings.model || 'deepseek-flash',
    baseUrl: (settings.baseUrl || 'https://api.deepseek.com').replace(/\/+$/, ''),
  }
}

function extractJson(content: string): Record<string, any> {
  const trimmed = String(content || '').trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  try {
    return JSON.parse(candidate)
  } catch {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1))
    throw new Error('模型返回的不是可解析的 JSON')
  }
}

async function callDeepSeekOnce(
  state: StaticState,
  messages: Array<{ role: string; content: string }>,
  { jsonMode = true, maxTokens = 24000, thinking = true, timeoutMs = 150000 } = {},
) {
  const config = configuredAi(state)
  if (!state.model.apiKey.trim()) {
    throw new Error('请先在设置里填写 DeepSeek API 密钥')
  }
  const startedAt = Date.now()
  let response: Response
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${state.model.apiKey.trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        ...(thinking
          ? { thinking: { type: 'enabled' }, reasoning_effort: 'high' }
          : { thinking: { type: 'disabled' }, temperature: 0 }),
        max_tokens: maxTokens,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    if ((error as Error)?.name === 'TimeoutError') {
      throw new Error('DeepSeek 请求超时，请稍后重试')
    }
    throw new Error('暂时连接不上 DeepSeek，请检查网络或接口地址')
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = asString(body?.error?.message)
    if (response.status === 401) {
      throw new Error('DeepSeek 凭证无效，请检查浏览器里保存的 API 密钥')
    }
    if (response.status === 429) throw new Error('DeepSeek 请求过于频繁，请稍后再试')
    throw new Error(
      `DeepSeek 调用失败（${response.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`,
    )
  }
  const data = await response.json()
  const choice = data?.choices?.[0]
  const content = choice?.message?.content
  const meta = {
    provider: 'deepseek',
    model: data?.model || config.model,
    latencyMs: Date.now() - startedAt,
    thinking,
    finishReason: choice?.finish_reason || null,
    usage: data?.usage || null,
  }
  if (!content || !String(content).trim()) {
    const reason =
      meta.finishReason === 'length'
        ? '模型输出额度已用尽，最终正文为空'
        : '模型只返回了推理过程，没有返回最终正文'
    throw new Error(`${reason}。已完成 ${(meta.latencyMs / 1000).toFixed(1)} 秒`)
  }
  try {
    return { value: jsonMode ? extractJson(content) : content, meta }
  } catch {
    throw new Error(`模型返回的格式无法识别。已完成 ${(meta.latencyMs / 1000).toFixed(1)} 秒`)
  }
}

async function callDeepSeek(
  state: StaticState,
  messages: Array<{ role: string; content: string }>,
  options: {
    jsonMode?: boolean
    maxTokens?: number
    thinking?: boolean
    timeoutMs?: number
  } = {},
) {
  try {
    return await callDeepSeekOnce(state, messages, options)
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (
      options.jsonMode !== false &&
      (message.includes('格式无法识别') || message.includes('最终正文为空'))
    ) {
      const retried = await callDeepSeekOnce(state, messages, {
        ...options,
        thinking: false,
        maxTokens: Math.min(Number(options.maxTokens || 16000), 16000),
      })
      ;(retried.meta as any).repaired = true
      return retried
    }
    throw error
  }
}

function cleanOcrText(value: unknown) {
  return String(value || '')
    .replace(/<｜ref｜>/gu, '')
    .replace(/<｜\/ref｜>/gu, '')
    .replace(/<｜box｜>\[\[.*?\]\]<｜\/box｜>/gu, '')
    .replace(/<｜box｜>.*?<｜\/box｜>/gu, '')
    .trim()
}

export async function importPdfStatic(file: File): Promise<Attachment> {
  const state = await getState()
  if (!state.model.apiKey.trim()) throw new Error('请先在设置中配置 DeepSeek API 密钥')
  if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
    throw new Error('目前只支持 PDF 文件')
  }
  if (file.size > 105 * 1024 * 1024) throw new Error('PDF 超过 100MB 限制')
  const startedAt = Date.now()
  const form = new FormData()
  form.set('purpose', 'rich_layout_recognition')
  form.set('file', file, file.name)
  let response: Response
  try {
    response = await fetch(`${state.model.baseUrl.replace(/\/+$/, '')}/v1/tools/ocr`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${state.model.apiKey.trim()}` },
      body: form,
      signal: AbortSignal.timeout(200000),
    })
  } catch (error) {
    if ((error as Error)?.name === 'TimeoutError') throw new Error('PDF 识别超时，请重试')
    throw new Error('暂时无法连接 DeepSeek PDF 识别服务')
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const detail = asString((body as any)?.error?.message)
    if (response.status === 413) throw new Error('PDF 超过 100MB 限制')
    if (response.status === 402) throw new Error('DeepSeek 账户余额不足，无法识别 PDF')
    if (response.status === 401) throw new Error('DeepSeek 凭证无效，请重新配置')
    throw new Error(
      `PDF 识别失败（${response.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`,
    )
  }
  const text = (await response.text()).trim()
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('PDF 识别结果格式异常，请重试')
  }
  const pages = (Array.isArray(data.pages) ? data.pages : []).map((page: any) => ({
    index: Number(page.index || 0),
    text: cleanOcrText(page.text),
    finishReason: page.finish_reason || null,
  }))
  const attachment: Attachment = {
    id: uid('file_'),
    name: file.name,
    size: file.size,
    mime: 'application/pdf',
    pageCount: Number(data.page_count || pages.length),
    importedAt: now(),
    ocrText: pages
      .map((page: any) => `[第 ${page.index + 1} 页]\n${page.text}`)
      .join('\n\n'),
    pages,
    downloadUrl: `idb://files/${file.name}`,
    latencyMs: Date.now() - startedAt,
  } as Attachment
  await idbPutFile(attachment.id, file)
  state.attachments.unshift(attachment)
  await persist(state)
  return attachment
}

export async function openPdfStatic(id: string) {
  const popup = window.open('about:blank', '_blank')
  const file = await idbGetFile(id)
  if (!file) {
    popup?.close()
    throw new Error('浏览器中没有找到这个原始 PDF')
  }
  const url = URL.createObjectURL(file)
  if (popup) popup.location.href = url
  else window.location.assign(url)
  window.setTimeout(() => URL.revokeObjectURL(url), 60000)
}

export async function getPdfStatic(id: string) {
  return idbGetFile(id)
}

function compactContent(content: MethodContent) {
  const text = (value: string, max: number) => String(value || '').slice(0, max)
  return {
    whenToUse: text(content.whenToUse, 500),
    coreLogic: text(content.coreLogic, 800),
    steps: content.steps.slice(0, 14).map((item) => text(item.text, 700)),
    pitfalls: content.pitfalls.slice(0, 10).map((item) => text(item.text, 500)),
    checks: content.checks.slice(0, 16).map((item) => ({
      text: text(item.text, 500),
      required: item.required !== false,
    })),
    examples: content.examples.slice(0, 6).map((item) => text(item.text, 500)),
  }
}

function treeContext(methods: MethodNode[], relevantIds: string[] = []) {
  const relevant = new Set(relevantIds)
  return {
    catalog: methods.map((node) => ({
      id: node.id,
      parentId: node.parentId,
      title: node.title,
      path: node.path.map((item) => item.title).join(' / '),
      hasChildren: methods.some((item) => item.parentId === node.id),
      detailIncluded: relevant.has(node.id),
    })),
    relevantDetails: methods
      .filter((node) => relevant.has(node.id))
      .map((node) => ({
        id: node.id,
        parentId: node.parentId,
        title: node.title,
        path: node.path.map((item) => item.title).join(' / '),
        content: compactContent(node.content),
      })),
  }
}

function creationSystemPrompt(context: unknown) {
  return `你是一个严谨的个人方法论整理助手。用户是产品经理，正在维护一棵只属于他的方法论树。

1. 你只能提出提案，不能直接写入正式库。
2. 不要用外部通用知识冒充用户的既有方法。
3. 补充已有问题时用 update；独立成体系时用 create 成子方法；没有合适上位分类时才新建分支。
4. 混杂笔记要拆成多条独立提案。
5. steps 必须是可照着执行的先后步骤；checks 中的 required=true 表示必查。
6. 新建分支下再建子方法时，分支提案给出 tempKey（如 branch-1），子提案 parentId 写 "@proposal:branch-1"。
7. update 的数组字段是替换后的完整数组，基于 relevantDetails 保留原内容。
8. 信息明显不足时先问 1-3 个问题并返回空 proposals。
9. 必须先用思考模式理解完整输入，再主动纠错、补漏和补充边界；不能机械复述。
10. 原文整理、AI 纠错、AI 补充和不确定项必须分开标注。

正式树：${JSON.stringify(context)}

只输出 JSON：
{"reply":"中文回复","ready":true,"analysis":{"understood":"理解到的核心意思","structure":["整理后的结构"],"corrections":[{"original":"原文问题","correction":"纠正","reason":"原因"}],"supplements":[{"point":"AI补充","reason":"原因","kind":"supplement"}],"uncertainties":["不确定点"]},"proposals":[{"action":"create|update|move|delete|merge","title":"简短动作名","rationale":"为什么这样归位","review":{"understood":"针对该方法的理解","corrections":["采纳的纠错"],"supplements":["采纳的补全"],"uncertainties":["待确认点"]},"targetNodeId":"已有方法 id 或 null","parentId":"位置 id、@proposal:tempKey 或 null","tempKey":"仅新建父分支","sourceNodeId":"仅 merge","after":{"title":"正式标题","content":{"whenToUse":"可空","coreLogic":"可空","steps":["步骤"],"pitfalls":["易漏点"],"checks":[{"text":"检查项","required":true}],"examples":["例子"]}}}]}`
}

function demoStepsFromText(text: string) {
  const markerSteps: string[] = []
  const pattern = /(?:先|首先|再|然后|接着|随后|最后)([^，,。；;\n]{4,80})/gu
  for (const match of text.matchAll(pattern)) {
    const step = match[1]
      .replace(/^(要|需要|去|我会|我通常|一般会)/u, '')
      .replace(/[。；;]$/u, '')
      .trim()
    if (step.length >= 4 && !markerSteps.includes(step)) markerSteps.push(step)
  }
  if (markerSteps.length >= 2) return markerSteps.slice(0, 10)
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s\-*•\d.、)）]+/u, '').trim())
    .filter(
      (line) =>
        line.length >= 4 &&
        line.length < 160 &&
        !/^(写\s*prd|失败和兜底|上线复盘|超时重试提醒)/iu.test(line) &&
        !/[：:]$/u.test(line),
    )
    .slice(0, 10)
}

function demoChecksFromText(text: string): Entry[] {
  const checks: Entry[] = []
  const add = (value: string) => {
    const clean = value.trim().replace(/[。；;]$/u, '')
    if (clean.length >= 4 && !checks.some((item) => item.text === clean)) {
      checks.push({
        id: `item_demo_${Date.now()}_${checks.length}`,
        text: clean,
        required: true,
      })
    }
  }
  if (/跳转失败/u.test(text)) {
    add('跳转失败时必须提示用户，并明确是否可以重试或如何恢复')
  }
  if (/支付超时|接口超时|超时/u.test(text)) {
    add('接口或支付超时后，必须告知用户当前状态，并提供重试或恢复路径')
  }
  if (/失败.*兜底|兜底.*失败/u.test(text) && !checks.length) {
    add('失败时要说明触发条件、给用户什么提示、怎样重试或恢复')
  }
  for (const line of text.split(/[。；;\n]/u)) {
    const clean = line.trim()
    if (clean.length >= 6 && /必查|必须检查/u.test(clean) && !/完成后会检查/u.test(clean)) {
      add(clean.replace(/^.*?必查(?:项)?[：:，,]?/u, ''))
    }
  }
  return checks
}

function demoProposalFromText(
  title: string,
  text: string,
  methods: MethodNode[],
  hint = '',
) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s\-*•\d.、)）]+/u, '').trim())
    .filter(Boolean)
  const steps = demoStepsFromText(text)
  const checks = demoChecksFromText(text)
  const direct = searchApproved(methods, text, { limit: 1, threshold: 2 })[0]?.node
  const explicitlySupplements = /补充|补进|补到|追加|异常兜底/u.test(
    `${hint} ${text.slice(0, 80)}`,
  )
  if (direct && explicitlySupplements) {
    const newChecks = [...direct.content.checks]
    const sourceLines = lines.filter((line) =>
      /重试|恢复|兜底|必查|检查|失败/u.test(line),
    )
    for (const line of sourceLines.length ? sourceLines : [text.slice(0, 160)]) {
      if (!newChecks.some((item) => item.text === line)) {
        newChecks.push({ id: uid('item_'), text: line, required: true })
      }
    }
    return {
      action: 'update',
      title: `补充「${direct.title}」的失败与兜底检查`,
      rationale: `这段内容直接回答的是「${direct.title}」中怎样处理异常，放进已有方法的必查项。`,
      targetNodeId: direct.id,
      after: { title: direct.title, content: { checks: newChecks } },
    }
  }
  return {
    action: 'create',
    title: `新建「${title}」`,
    rationale: '当前正式树里还没有能够直接承接这套先后顺序的方法，建议先作为独立方法。',
    parentId: null,
    after: {
      title,
      content: {
        whenToUse: hint || '在做同类产品方案时使用。',
        coreLogic: '先想清楚完整路径，再沿路径逐步检查正常与异常情况。',
        steps,
        checks: checks.length
          ? checks
          : lines
              .filter((line) => /提示|重试|恢复|兜底|失败|验证/u.test(line))
              .map((line) => ({ id: uid('item_'), text: line, required: true })),
      },
    },
  }
}

function demoCreationResult(
  methods: MethodNode[],
  messages: Message[],
): { reply: string; ready: boolean; proposals: unknown[] } {
  const userMessages = messages.filter((item) => item.role === 'user')
  const latest = userMessages.at(-1)?.content || ''
  const combined = userMessages.map((item) => item.content).join('\n')
  const moveMatch = latest.match(
    /(?:把|将)\s*[「“"]?(.+?)[」”"]?\s*(?:移动|移|放)(?:到|至|进)\s*[「“"]?(.+?)[」”"]?(?:下面|之下|下|中|里)?[。.!！?？]?$/u,
  )
  if (moveMatch) {
    const cleanName = (value: string) =>
      value.replace(/(?:这个|这条|已有的)?(?:子)?方法$/u, '').trim()
    const sourceTitle = cleanName(moveMatch[1])
    const destinationTitle = cleanName(moveMatch[2])
    const source = methods.find(
      (node) =>
        node.title === sourceTitle ||
        node.title.includes(sourceTitle) ||
        sourceTitle.includes(node.title),
    )
    const destination = methods.find(
      (node) =>
        node.title === destinationTitle ||
        node.title.includes(destinationTitle) ||
        destinationTitle.includes(node.title),
    )
    if (source && destination) {
      return {
        reply: `我查到「${source.title}」现在在「${source.path.map((item) => item.title).join(' / ')}」。可以把它移动到「${destination.title}」下面，正文和必查项保持原样。`,
        ready: true,
        proposals: [
          {
            action: 'move',
            title: `移动「${source.title}」到「${destination.title}」下`,
            rationale: `“${source.title}”补充的是「${destination.title}」这个体系里的问题，移动后路径更准确。`,
            targetNodeId: source.id,
            parentId: destination.id,
          },
        ],
      }
    }
    return {
      reply: `我没有同时找到“${sourceTitle}”和“${destinationTitle}”这两条正式方法。`,
      ready: false,
      proposals: [],
    }
  }
  const structured =
    latest.length > 90 || /(^|\n)\s*[一二三四五六七八九十\d]+[.、)]/u.test(latest)
  if (userMessages.length === 1 && !structured) {
    return {
      reply:
        '可以，我们先把你认可的思考顺序问清楚。请补充三点：\n1. 做这件事时，你通常会先想什么、再做什么？\n2. 哪一步最容易漏，漏了会带来什么结果？\n3. 完成后你会用哪些必查项确认没有遗漏？\n\n你按直觉回答即可，不需要整理格式。',
      ready: false,
      proposals: [],
    }
  }
  if (/上线|复盘|验证效果/u.test(latest) && /PRD|需求|超时|重试/u.test(latest)) {
    const prdLines = latest.split(/\r?\n/).filter((line) =>
      /PRD|需求|步骤|背景|目标|正常流程/u.test(line),
    )
    const retryLines = latest
      .split(/\r?\n/)
      .filter((line) => /超时|重试|恢复|失败/u.test(line))
    const launchLines = latest
      .split(/\r?\n/)
      .filter((line) => /上线|复盘|验证|指标|灰度/u.test(line))
    const existingPrd = methods.find((node) => /PRD|产品需求文档/iu.test(node.title))
    const retryCheck =
      retryLines.join('；').replace(/^.*?[:：]/u, '') ||
      '接口或跳转超时后，必须提示用户、明确能否重试，并提供返回或恢复路径'
    const prdProposal = existingPrd
      ? {
          action: 'update',
          title: `补充「${existingPrd.title}」的超时、重试与恢复检查`,
          rationale:
            '这段提醒直接回答的是 PRD 完成前如何检查异常与兜底，适合补进已有方法的必查项。',
          targetNodeId: existingPrd.id,
          after: {
            title: existingPrd.title,
            content: {
              steps: [
                ...existingPrd.content.steps,
                ...demoStepsFromText(prdLines.join('\n'))
                  .filter(
                    (step) =>
                      !existingPrd.content.steps.some((item) => item.text.includes(step)),
                  )
                  .map((text) => ({ id: uid('item_'), text })),
              ],
              checks: [
                ...existingPrd.content.checks,
                ...(existingPrd.content.checks.some((item) =>
                  item.text.includes(retryCheck),
                )
                  ? []
                  : [{ id: uid('item_'), text: retryCheck, required: true }]),
              ],
            },
          },
        }
      : demoProposalFromText('PRD 写作', prdLines.join('\n') || latest, methods)
    const launchProposal = demoProposalFromText(
      '上线复盘',
      launchLines.join('\n') ||
        '上线后先看核心指标，再收集问题并定位原因，最后沉淀改进项。',
      methods,
      '版本上线后使用',
    )
    return {
      reply:
        '我按“在补充什么问题”和“新回答了什么问题”来拆：超时重试是在补充 PRD 的必查项；上线后看指标、复盘并沉淀改进，是一套独立方法。两条可以分别审批。',
      ready: true,
      proposals: [prdProposal, launchProposal].filter(Boolean),
    }
  }
  const namedMatch = combined.match(/(?:叫|名为|称作)\s*[「“"]?([^」”"，。\n]{2,20})/u)
  const titleMatch = combined.match(
    /(?:整理|创建|形成|做一份|写一份)?[「“"]?([^，。\n「」“”"]{2,18}?)(?:的)?(?:方法|流程|步骤)/u,
  )
  const rawTitle = titleMatch?.[1]
    ?.replace(/^(写|做|整理)(?=PRD|产品|竞品|市场)/iu, '')
    .trim()
  const title = /PRD|产品需求文档|需求文档/iu.test(combined)
    ? 'PRD 写作'
    : namedMatch?.[1]?.trim() ||
      rawTitle ||
      latest.split(/[。！？\n]/u)[0]?.slice(0, 32) ||
      '新方法'
  return {
    reply: `我把你两轮里提到的顺序整理成了「${title}」草案，并把失败提示、重试和恢复放进了必查项。请先看右侧的来源判断和原文。`,
    ready: true,
    proposals: [demoProposalFromText(title, combined, methods, '写需求方案时使用')],
  }
}

function demoRevisionResult(proposal: Proposal, feedback: string) {
  const after = clone(proposal.after)
  const clean = asString(feedback)
  if (/标题|题目|名称/u.test(clean)) {
    const match = clean.match(/改成[「“"]?([^」”"，。]+)/u)
    if (match && after.title) after.title = match[1].trim()
  }
  const quoted = [...clean.matchAll(/[「“"]([^」”"]{2,})[」”"]/gu)].map((match) =>
    match[1].trim(),
  )
  if (quoted.length && after.content) {
    if (/检查|必查|重试|失败|兜底/u.test(clean)) {
      after.content.checks = [
        ...after.content.checks,
        { id: uid('item_'), text: quoted.at(-1)!, required: true },
      ]
    } else if (/步骤|顺序|先后/u.test(clean)) {
      after.content.steps = [
        ...after.content.steps,
        { id: uid('item_'), text: quoted.at(-1)! },
      ]
    }
  } else if (/更具体|具体一点|展开/u.test(clean)) {
    after.content.steps = after.content.steps.map((item) => ({
      ...item,
      text: /[。；]$/u.test(item.text)
        ? item.text
        : `${item.text}，说明判断依据并写下下一步动作`,
    }))
  }
  return {
    reply: `我按你的意见改了一版。这次仍然只是待审批草案，确认后才会进入正式树。`,
    ready: true,
    proposals: [
      {
        action: proposal.action,
        title: `${proposal.title.replace(/（已修改）$/u, '')}（已修改）`,
        rationale: `${proposal.rationale} 这次根据你的意见调整：${clean}`,
        targetNodeId: proposal.targetNodeId,
        parentId: after.parent_id,
        tempKey: proposal.tempKey,
        sourceNodeId: after.source_node_id,
        after,
      },
    ],
  }
}

function normalizeModelOutput(result: Record<string, any>) {
  return {
    reply: asString(result.reply) || '我看过你的内容了，还没有形成可以写入的方法草案。',
    ready: Boolean(result.ready),
    proposals: Array.isArray(result.proposals) ? result.proposals : [],
    analysis: result.analysis && typeof result.analysis === 'object' ? result.analysis : null,
  }
}

async function generateCreationOutput(
  state: StaticState,
  conversation: Conversation,
  messages: Message[],
) {
  const config = configuredAi(state)
  const methods = activeMethods(state)
  if (config.mode === 'demo') {
    return {
      ...demoCreationResult(methods, messages),
      meta: { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false },
    }
  }
  if (config.mode !== 'deepseek') throw new Error('请先配置 DeepSeek API 密钥')
  const latest = messages.filter((item) => item.role === 'user').at(-1)?.content || ''
  const relevant = searchApproved(methods, latest, { limit: 14, threshold: 1.5 }).map(
    (item) => item.node.id,
  )
  const response = await callDeepSeek(
    state,
    [
      {
        role: 'system',
        content: creationSystemPrompt(treeContext(methods, relevant)),
      },
      ...messages.slice(-18).map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: String(message.metadata?.modelContent || message.content),
      })),
    ],
    { maxTokens: 24000, thinking: true },
  )
  return { ...normalizeModelOutput(response.value), meta: response.meta }
}

async function reviseOutput(
  state: StaticState,
  conversation: Conversation,
  proposal: Proposal,
  feedback: string,
) {
  if (configuredAi(state).mode === 'demo') {
    return {
      ...demoRevisionResult(proposal, feedback),
      meta: { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false },
    }
  }
  if (configuredAi(state).mode !== 'deepseek') throw new Error('请先配置 DeepSeek API 密钥')
  const methods = activeMethods(state)
  const response = await callDeepSeek(
    state,
    [
      {
        role: 'system',
        content: creationSystemPrompt(treeContext(methods)),
      },
      ...conversationMessageList(state, conversation.id, 12).map((message) => ({
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: String(message.metadata?.modelContent || message.content),
      })),
      {
        role: 'user',
        content: `请根据我的拒绝意见修改下面的提案，并输出替代提案，不要重复输出旧提案。\n被拒绝的提案：${JSON.stringify(proposal)}\n我的意见：${feedback}`,
      },
    ],
    { maxTokens: 24000, thinking: true },
  )
  return { ...normalizeModelOutput(response.value), meta: response.meta }
}

function sourceBundle(nodes: MethodNode[]) {
  return nodes.map((node, index) => ({
    sourceId: node.id,
    index: index + 1,
    title: node.title,
    path: node.path.map((item) => item.title).join(' / '),
    content: node.content,
    version: node.version,
  }))
}

async function realAnswer(
  state: StaticState,
  conversation: Conversation,
  question: string,
) {
  const methods = activeMethods(state)
  const ranked = searchApproved(methods, question, { limit: 7, threshold: 6 })
  const nodes = ranked.map((item) => item.node)
  if (!nodes.length) return null
  const previous = conversationMessageList(state, conversation.id)
    .filter((item) => item.role === 'user' && item.content !== question)
    .at(-1)?.content
  const response = await callDeepSeek(
    state,
    [
      {
        role: 'system',
        content: `你是用户的个人方法论库检索助手。只能根据提供的已批准来源回答，不得用外部知识补充成用户的方法。
用中文给出直接答案和步骤；只能引用给出的 sourceId；来源不能回答时 found=false；mustChecks 只列来源中 required=true 且相关的原文检查项。
可用来源：${JSON.stringify(sourceBundle(nodes))}
输出 JSON：{"found":true,"answer":"中文回答","usedSourceIds":["来源 id"],"mustChecks":[{"sourceId":"来源 id","text":"检查项原文"}]}`,
      },
      {
        role: 'user',
        content: previous
          ? `上一轮问题：${previous}\n本轮问题：${question}`
          : question,
      },
    ],
    { maxTokens: 12000, thinking: true },
  )
  const modelResponse = response.value
  const validIds = new Set(nodes.map((node) => node.id))
  const usedIds = Array.isArray(modelResponse.usedSourceIds)
    ? modelResponse.usedSourceIds.filter((id: string) => validIds.has(id))
    : []
  const found = modelResponse.found !== false && usedIds.length > 0
  return {
    found,
    answer: asString(modelResponse.answer),
    usedIds,
    nodes: found ? nodes.filter((node) => usedIds.includes(node.id)) : [],
    meta: response.meta,
  }
}

function requiredChecksForNodes(nodes: MethodNode[]) {
  return nodes.flatMap((node) =>
    node.content.checks
      .filter((item) => item.required)
      .map((item) => ({ sourceId: node.id, text: item.text })),
  )
}

function demoAnswer(question: string, ranked: ReturnType<typeof searchApproved>) {
  if (!ranked.length) {
    return {
      found: false,
      answer: `我查了当前已批准的最新版方法论，还没有找到与「${question.slice(0, 32)}」相关的记录。你可以把这次想到的内容交给 AI 整理，批准后我才会在以后的回答里使用它。`,
      usedIds: [] as string[],
      nodes: [] as MethodNode[],
    }
  }
  const top = ranked[0].node
  const lines = [`你的方法库里最直接对应的是《${top.title}》。`]
  if (top.content.steps.length) {
    lines.push('可以按你认可的顺序这样走：')
    top.content.steps.forEach((step, index) => lines.push(`${index + 1}. ${step.text}`))
  } else if (top.content.coreLogic) {
    lines.push(top.content.coreLogic)
  }
  const required = top.content.checks.filter((item) => item.required)
  if (required.length) {
    lines.push('完成前，重点核对：')
    required.forEach((item) => lines.push(`- ${item.text}`))
  }
  return {
    found: true,
    answer: `${lines.join('\n')}\n\n以上只来自你已批准的方法，没有混入外部答案。[1]`,
    usedIds: [top.id],
    nodes: [top],
  }
}

function checkTerms(text: string) {
  const known = [
    '跳转',
    '失败',
    '异常',
    '提示',
    '重试',
    '恢复',
    '返回',
    '兜底',
    '降级',
    '超时',
    '权限',
    '登录',
    '支付',
    '记录',
    '校验',
    '验证',
    '验收',
    '数据',
  ]
  return known.filter((term) => text.includes(term))
}

function demoCheck(draft: string, ranked: ReturnType<typeof searchApproved>) {
  if (!ranked.length) {
    return {
      found: false,
      answer:
        '我没有从你已批准的方法里找到可以用来检查这份草稿的内容，因此不会用外部通用模板冒充你的方法。',
      usedIds: [] as string[],
      nodes: [] as MethodNode[],
      covered: [] as CheckFinding[],
      missing: [] as CheckFinding[],
      unclear: [] as CheckFinding[],
      extraSuggestions: [] as string[],
    }
  }
  const nodes = ranked.map((item) => item.node)
  const covered: CheckFinding[] = []
  const missing: CheckFinding[] = []
  const unclear: CheckFinding[] = []
  for (const node of nodes) {
    for (const check of node.content.checks.filter((item) => item.required !== false)) {
      const terms = checkTerms(check.text)
      const present = terms.filter((term) => draft.includes(term))
      const absent = terms.filter((term) => !draft.includes(term))
      if (terms.length && present.length === terms.length) {
        covered.push({
          sourceId: node.id,
          check: check.text,
          evidence: `草稿已出现：${present.join('、')}`,
        })
      } else if (present.length > 0 && absent.length > 0) {
        missing.push({
          sourceId: node.id,
          check: check.text,
          reason: `草稿提到了“${present.join('、')}”，但没有说明“${absent.join('、')}”如何处理。`,
          suggestion: `把“${absent.join('、')}”补到对应异常分支：写清触发条件、用户看到的提示、可选的恢复动作。`,
        })
      } else if (terms.length) {
        missing.push({
          sourceId: node.id,
          check: check.text,
          reason: `草稿没有写到这条必查项要求的${terms.join('、')}处理。`,
          suggestion: '补一段异常分支，而不是只停留在正常流程。',
        })
      } else {
        unclear.push({
          sourceId: node.id,
          check: check.text,
          reason: '草稿没有给出足够明确的描述，无法判断是否覆盖。',
          question: '请确认这里的判断标准、触发条件和结果是什么。',
        })
      }
    }
  }
  return {
    found: true,
    answer: missing.length
      ? `对照你的方法，这份草稿覆盖了 ${covered.length} 项，具体缺少 ${missing.length} 项处理，另有 ${unclear.length} 项信息不足。最需要补的是异常路径，而不只是正常流程。`
      : `对照你的方法，当前必查项没有发现明确缺口；仍有 ${unclear.length} 项信息不足。`,
    usedIds: nodes.map((node) => node.id),
    nodes,
    covered,
    missing,
    unclear,
    extraSuggestions: [] as string[],
  }
}

async function realCheck(state: StaticState, draft: string) {
  const methods = activeMethods(state)
  const ranked = searchApproved(methods, draft, { limit: 5, threshold: 2.6 })
  const nodes = ranked.map((item) => item.node)
  if (!nodes.length) return null
  const response = await callDeepSeek(
    state,
    [
      {
        role: 'system',
        content: `你是个人方法论审阅助手。只根据给出的已批准方法，逐项检查草稿。
covered 是明确做到的内容；missing 是具体缺少的处理；unclear 是信息不足；每条都要绑定 sourceId 和具体检查项。
来源无法连接时 found=false，不得用通用模板冒充用户方法。来源之外的提醒只能放入 extraSuggestions。
已批准来源：${JSON.stringify(sourceBundle(nodes))}
草稿：${draft}
输出 JSON：{"found":true,"answer":"总体判断","usedSourceIds":["来源 id"],"covered":[{"sourceId":"","check":"","evidence":""}],"missing":[{"sourceId":"","check":"","reason":"","suggestion":""}],"unclear":[{"sourceId":"","check":"","reason":"","question":""}],"extraSuggestions":["方法库补充建议"]}`,
      },
      { role: 'user', content: draft },
    ],
    { maxTokens: 18000, thinking: true },
  )
  const modelResponse = response.value
  const validIds = new Set(nodes.map((node) => node.id))
  const usedIds = Array.isArray(modelResponse.usedSourceIds)
    ? modelResponse.usedSourceIds.filter((id: string) => validIds.has(id))
    : []
  const filterItems = (items: unknown): CheckFinding[] =>
    (Array.isArray(items) ? items : [])
      .filter(
        (item: any) => item && validIds.has(item.sourceId) && asString(item.check),
      )
      .map((item: any) => ({
        sourceId: item.sourceId,
        check: asString(item.check),
        evidence: asString(item.evidence),
        reason: asString(item.reason),
        suggestion: asString(item.suggestion),
        question: asString(item.question),
      }))
  return {
    found: modelResponse.found !== false && usedIds.length > 0,
    answer: asString(modelResponse.answer),
    usedIds,
    nodes: nodes.filter((node) => usedIds.includes(node.id)),
    covered: filterItems(modelResponse.covered),
    missing: filterItems(modelResponse.missing),
    unclear: filterItems(modelResponse.unclear),
    extraSuggestions: Array.isArray(modelResponse.extraSuggestions)
      ? modelResponse.extraSuggestions.map(asString).filter(Boolean)
      : [],
    meta: response.meta,
  }
}

function normalizeTreeNodes(rawNodes: unknown, methods: MethodNode[]): DraftTreeNode[] {
  const validFormal = new Set(methods.map((node) => node.id))
  const source = (Array.isArray(rawNodes) ? rawNodes : []) as Array<Record<string, any>>
  const usedIds = new Set<string>()
  const nodes: DraftTreeNode[] = []
  source.forEach((raw, index) => {
    let id = asString(raw.id || raw.tempId) || `d${index + 1}`
    if (usedIds.has(id)) id = `d${index + 1}_${usedIds.size}`
    usedIds.add(id)
    const title = asString(raw.title)
    if (!title) return
    const formalParent =
      asString(raw.formalParentId || raw.parentId) &&
      validFormal.has(asString(raw.formalParentId || raw.parentId))
        ? asString(raw.formalParentId || raw.parentId)
        : null
    nodes.push({
      id,
      parentRef: asString(raw.parentRef) || null,
      formalParentId: formalParent,
      title: title.slice(0, 120),
      kind: raw.kind === 'branch' ? 'branch' : 'method',
      reason: asString(raw.reason).slice(0, 800),
      formalNodeId: null,
    })
  })
  const ids = new Set(nodes.map((node) => node.id))
  const hasChild = new Set<string>()
  for (const node of nodes) {
    if (node.parentRef && ids.has(node.parentRef)) hasChild.add(node.parentRef)
    else node.parentRef = null
  }
  for (const node of nodes) {
    if (hasChild.has(node.id)) node.kind = 'branch'
  }
  return nodes
}

function demoStructure(input: string): { reply: string; analysis: AnalysisResult; nodes: DraftTreeNode[] } {
  const nodes: DraftTreeNode[] = []
  const add = (id: string, parentRef: string | null, formalParentId: string | null, title: string, kind: 'branch' | 'method') =>
    nodes.push({ id, parentRef, formalParentId, title, kind, reason: '按原文主题和问题边界归入同一棵知识树。' })
  if (/心态|焦虑|自信|恢复/u.test(input)) {
    add('mind', null, null, '心态', 'branch')
    add('recover', 'mind', null, '恢复', 'branch')
    add('anxiety', 'recover', null, '焦虑恢复', 'method')
    add('confidence', 'recover', null, '自信恢复', 'method')
  }
  if (/需求|PRD|产品/u.test(input)) {
    add('product', null, null, '产品方法', 'branch')
    add('requirement', 'product', null, '需求设计', 'method')
    add('prd', 'product', null, 'PRD 撰写', 'method')
  }
  if (!nodes.length) {
    add('topic', null, null, '新知识体系', 'branch')
    add('method', 'topic', null, '第一条方法', 'method')
  }
  return {
    reply: '我先按原文中的问题归属画出了结构。请检查虚线上的分支和方块位置；结构确认后再逐个整理方法论正文。',
    analysis: {
      understood: '这份内容包含多个主题，适合先建立知识树，再逐条整理可执行的方法。',
      structure: nodes.filter((node) => node.kind === 'branch').map((node) => node.title),
      corrections: [],
      supplements: [],
      uncertainties: [],
    },
    nodes,
  }
}

async function generateStructureOutput(
  state: StaticState,
  input: string,
  feedback = '',
) {
  const methods = activeMethods(state)
  if (configuredAi(state).mode === 'demo') return demoStructure(input)
  if (configuredAi(state).mode !== 'deepseek') throw new Error('请先配置 DeepSeek API 密钥')
  const response = await callDeepSeek(
    state,
    [
      {
        role: 'system',
        content: `你是知识结构设计师。用户会粘贴混杂多个领域和不同颗粒度的内容。你的第一步不是写正文，而是整理一张准确、克制的知识结构图。
规则：
1. 先按主题与问题边界划分树；分类节点 kind=branch，真正能独立执行的方法叶子 kind=method。
2. 不要把每个 bullet 都变成节点，也不要把多个独立方法硬塞进一个大节点。
3. 先尽量挂到现有正式树的合适父节点；只有现有树没有合适位置时才创建新根。
4. 新节点之间用 parentRef 表示父子；连接到现有树用 formalParentId。
5. 只输出结构、归类理由和必要分析，不在这里展开完整方法论。
现有树目录：${JSON.stringify(methods.map((node) => ({ id: node.id, title: node.title, path: node.path.map((p) => p.title).join(' / ') })))}
输出 JSON：
{"reply":"简短说明","analysis":{"understood":"","structure":[],"corrections":[],"supplements":[],"uncertainties":[]},"nodes":[{"id":"d1","parentRef":"d2 或 null","formalParentId":"现有节点 id 或 null","title":"节点名","kind":"branch|method","reason":"归类理由"}]}
${feedback ? `\n用户要求按以下意见修改结构：${feedback}` : ''}`,
      },
      { role: 'user', content: input },
    ],
    { maxTokens: 24000, thinking: true },
  )
  const value = response.value
  return {
    reply: asString(value.reply) || '结构已更新，请继续检查虚线分支。',
    analysis: value.analysis && typeof value.analysis === 'object' ? value.analysis : null,
    nodes: normalizeTreeNodes(value.nodes, methods),
    meta: response.meta,
  }
}

function normalizeDraftContent(raw: Record<string, any>, input: string): DraftMethodContent {
  const steps = (Array.isArray(raw.steps) ? raw.steps : []).map((step: any, index: number) => {
    const text = asString(step?.text || step)
    return {
      id: uid('step_'),
      title: asString(step?.title) || `第 ${index + 1} 步`,
      text,
    }
  }).filter((step: { text: string }) => step.text)
  return {
    background: asString(raw.background) || '当你需要处理这一类问题时。',
    objective: asString(raw.objective) || '形成明确、可执行的处理结果。',
    steps: steps.length
      ? steps
      : [
          { id: uid('step_'), title: '明确问题', text: '说清当前问题、目标和判断标准。' },
          { id: uid('step_'), title: '执行处理', text: '按原文中的核心办法逐步执行。' },
          { id: uid('step_'), title: '验收结果', text: '检查结果是否达到目标。' },
        ],
    cases: (Array.isArray(raw.cases) ? raw.cases : []).map((item: any) => ({
      id: uid('item_'),
      text: asString(item?.text || item),
    })).filter((item: { text: string }) => item.text),
    supplements: (Array.isArray(raw.supplements) ? raw.supplements : [])
      .map(asString)
      .filter(Boolean)
      .slice(0, 8),
    status: 'pending',
  }
}

async function generateDraftContents(state: StaticState, draft: TreeDraft, input: string) {
  const methodNodes = draft.nodes.filter((node) => node.kind === 'method')
  if (configuredAi(state).mode === 'demo') {
    for (const node of methodNodes) {
      node.content = normalizeDraftContent(
        {
          background: `当你正在处理“${node.title}”相关问题时使用。`,
          objective: `得到可以继续执行的“${node.title}”结果。`,
          steps: [
            { title: '明确现状', text: `先说清当前与“${node.title}”有关的触发情况、目标和限制。` },
            { title: '执行核心动作', text: `按照原文中与“${node.title}”有关的方法，逐步完成关键处理。` },
            { title: '形成下一步', text: '把判断结果整理成下一项可执行动作，并确认结果是否符合目标。' },
          ],
          cases: ['完成后，能够明确下一步做什么，并判断是否已经解决或需要调整。'],
          supplements: ['建议补充“什么情况算完成”的判断标准，避免只写动作却没有结果。'],
        },
        input,
      )
    }
    return
  }
  const response = await callDeepSeek(
    state,
    [
      {
        role: 'system',
        content: `结构已经由用户确认。现在为每个 kind=method 节点写一张可执行方法卡。
必须遵守：
- 只整理到对应节点，不添加无关知识。
- 顺序必须是“什么时候用 → 目标结果 Object → 有序步骤（步骤名称/具体动作）→ Case 验收”。
- 每一步都要能直接照着做；不要以原则、空泛口号代替动作。
- 可以在 supplements 提合理补全，但克制，不要扩写原文；每条说明缺什么以及为什么。
- 不创建条件分支字段。
树结构：${JSON.stringify(draft.nodes.map((n) => ({ id: n.id, title: n.title, kind: n.kind, parentRef: n.parentRef, formalParentId: n.formalParentId })))}
输出 JSON：{"methods":[{"nodeId":"节点 id","background":"","objective":"","steps":[{"title":"","text":""}],"cases":["Case 验收"],"supplements":["补全建议"]}]}`,
      },
      { role: 'user', content: input },
    ],
    { maxTokens: 30000, thinking: true },
  )
  const methods = Array.isArray(response.value.methods) ? response.value.methods : []
  for (const node of methodNodes) {
    const raw = methods.find((item: any) => item.nodeId === node.id) || {}
    node.content = normalizeDraftContent(raw, input)
  }
}

async function batchCreationMessage(
  state: StaticState,
  conversation: Conversation,
  content: string,
  extraMetadata: Record<string, unknown> = {},
) {
  const modelInput = String(extraMetadata.modelContent || content)
  const userMessage = addMessage(state, conversation.id, 'user', content, {
    kind: 'creation',
    ...extraMetadata,
  })
  if (conversation.title === '新建方法') conversation.title = content.slice(0, 32)
  await persist(state)
  const structure = await generateStructureOutput(state, modelInput)
  const draft: TreeDraft = {
    id: uid('draft_'),
    conversationId: conversation.id,
    status: 'structure_pending',
    nodes: structure.nodes,
    analysis: structure.analysis || null,
    reply: structure.reply,
    sourceInput: modelInput,
    createdAt: now(),
    updatedAt: now(),
  }
  state.treeDrafts.unshift(draft)
  const assistant = addMessage(state, conversation.id, 'assistant', structure.reply, {
    kind: 'draft',
    draftId: draft.id,
    analysis: draft.analysis,
    ...((structure as any).meta || {}),
  })
  addEvent(state, {
    type: 'draft_structure_created',
    category: 'creation',
    summary: `生成知识结构草稿：${draft.nodes.length} 个节点`,
    detail: { draftId: draft.id, question: content, analysis: draft.analysis },
    conversationId: conversation.id,
    proposalId: null,
    nodeId: null,
  })
  await persist(state)
  return { userMessage, assistant, draft }
}

async function approveDraftStructure(state: StaticState, draft: TreeDraft) {
  const createIds = new Set<string>()
  for (const node of draft.nodes) {
    if (draft.nodes.some((child) => child.parentRef === node.id)) createIds.add(node.id)
  }
  for (const node of draft.nodes) {
    if (!createIds.has(node.id)) continue
    if (node.formalNodeId) continue
    let parentId = node.formalParentId
    if (node.parentRef) {
      parentId = draft.nodes.find((item) => item.id === node.parentRef)?.formalNodeId || null
    }
    if (parentId && !getNode(state, parentId)) parentId = null
    const id = uid('node_')
    const siblings = activeStoredNodes(state).filter((item) => item.parentId === parentId)
    state.nodes.push({
      id,
      parentId,
      position: siblings.length,
      title: node.title,
      content: normalizeContent({}),
      status: 'active',
      createdAt: now(),
      updatedAt: now(),
      version: 0,
    })
    node.formalNodeId = id
    node.kind = 'branch'
    addVersion(state, id, 'create', '批量知识结构审批通过')
  }
  draft.status = 'content_pending'
  draft.updatedAt = now()
  await generateDraftContents(state, draft, draft.sourceInput || '')
  draft.updatedAt = now()
  addEvent(state, {
    type: 'draft_structure_approved',
    category: 'approval',
    summary: `结构审批通过：${draft.nodes.length} 个节点`,
    detail: { draftId: draft.id },
    conversationId: draft.conversationId,
    proposalId: null,
    nodeId: null,
  })
  await persist(state)
}

async function reviseDraftStructure(state: StaticState, draft: TreeDraft, feedback: string) {
  const result = await generateStructureOutput(
    state,
    draft.sourceInput || '',
    feedback,
  )
  draft.nodes = result.nodes
  draft.analysis = result.analysis || draft.analysis
  draft.reply = result.reply
  draft.structureFeedback = feedback
  draft.updatedAt = now()
  addEvent(state, {
    type: 'draft_structure_revised',
    category: 'creation',
    summary: '按意见调整知识结构',
    detail: { draftId: draft.id, feedback, reply: result.reply },
    conversationId: draft.conversationId,
    proposalId: null,
    nodeId: null,
  })
  await persist(state)
}

async function approveDraftNode(state: StaticState, draft: TreeDraft, nodeId: string) {
  const node = draft.nodes.find((item) => item.id === nodeId)
  if (!node || node.kind !== 'method' || !node.content) {
    throw new StaticHttpError('这不是需要审批正文的方法节点')
  }
  if (node.content.status === 'approved' && node.formalNodeId) return
  let parentId = node.formalParentId
  if (node.parentRef) parentId = draft.nodes.find((item) => item.id === node.parentRef)?.formalNodeId || null
  if (parentId && !getNode(state, parentId)) parentId = null
  const content = normalizeContent({
    whenToUse: node.content.background,
    coreLogic: node.content.objective,
    steps: node.content.steps.map((step) => ({ text: `${step.title}：${step.text}` })),
    checks: node.content.cases,
    pitfalls: [],
    examples: [],
  })
  const id = uid('node_')
  const siblings = activeStoredNodes(state).filter((item) => item.parentId === parentId)
  state.nodes.push({
    id,
    parentId,
    position: siblings.length,
    title: node.title,
    content,
    status: 'active',
    createdAt: now(),
    updatedAt: now(),
    version: 0,
  })
  addVersion(state, id, 'create', `批量整理逐条审批：${node.content.supplements.join('；')}`)
  node.formalNodeId = id
  node.content.status = 'approved'
  draft.updatedAt = now()
  if (draft.nodes.filter((item) => item.kind === 'method').every((item) => item.content?.status === 'approved')) {
    draft.status = 'completed'
  }
  addEvent(state, {
    type: 'draft_node_approved',
    category: 'approval',
    summary: `审批通过方法：${node.title}`,
    detail: { draftId: draft.id, nodeId: node.id, formalNodeId: id },
    conversationId: draft.conversationId,
    proposalId: null,
    nodeId: id,
  })
  await persist(state)
}

async function reviseDraftNode(state: StaticState, draft: TreeDraft, nodeId: string, feedback: string) {
  const node = draft.nodes.find((item) => item.id === nodeId)
  if (!node?.content || node.content.status === 'approved') {
    throw new StaticHttpError('这个节点当前不能修改')
  }
  if (configuredAi(state).mode === 'demo') {
    node.content.supplements = [
      ...node.content.supplements.filter((item) => !item.startsWith('已按修改意见')),
      `已按修改意见调整：${feedback}`,
    ]
    node.content.background = node.content.background.includes(feedback)
      ? node.content.background
      : `${node.content.background}（已结合意见：${feedback}）`
  } else {
    const response = await callDeepSeek(
      state,
      [
        {
          role: 'system',
          content: `请根据用户意见修改这一张方法卡。保留“背景、目标结果、有序步骤、Case 验收、克制补全建议”的结构，不添加无关内容。
当前方法卡：${JSON.stringify(node.content)}
输出 JSON：{"background":"","objective":"","steps":[{"title":"","text":""}],"cases":[],"supplements":[]}`,
        },
        { role: 'user', content: feedback },
      ],
      { maxTokens: 16000, thinking: true },
    )
    node.content = normalizeDraftContent(response.value, draft.sourceInput || '')
  }
  node.content.feedback = feedback
  draft.updatedAt = now()
  await persist(state)
}

function healthResponse(state: StaticState): Health & { runtime: 'static' } {
  return {
    ok: true,
    app: '个人方法论库',
    runtime: 'static',
    ai: configuredAi(state),
    dataDir: '当前浏览器 IndexedDB（仅此设备）',
    stats: {
      methods: activeStoredNodes(state).length,
      pending: state.proposals.filter((item) => item.status === 'pending').length,
      conversations: state.conversations.length,
      approvals: state.approvalLogs.length,
    },
    serverTime: now(),
  }
}

function createConversationState(state: StaticState, mode: string, title: string) {
  const safeMode = ['create', 'ask', 'check'].includes(mode) ? mode : 'create'
  const conversation: Conversation = {
    id: uid('conv_'),
    mode: safeMode as Conversation['mode'],
    title,
    createdAt: now(),
    updatedAt: now(),
  }
  state.conversations.unshift(conversation)
  return conversation
}

async function creationMessage(
  state: StaticState,
  conversation: Conversation,
  content: string,
  extraMetadata: Record<string, unknown> = {},
) {
  const userMessage = addMessage(state, conversation.id, 'user', content, {
    kind: 'creation',
    ...extraMetadata,
  })
  if (conversation.title === '新建方法') {
    conversation.title = content.replace(/\s+/g, ' ').slice(0, 32) || '新建方法'
  }
  addEvent(state, {
    type: 'creation_user_message',
    category: 'creation',
    summary: `提出整理需求：${content.slice(0, 32)}`,
    detail: { question: content, conversationId: conversation.id },
    conversationId: conversation.id,
    proposalId: null,
    nodeId: null,
  })
  await persist(state)
  const result = await generateCreationOutput(
    state,
    conversation,
    conversationMessageList(state, conversation.id),
  )
  const proposals = result.proposals.length
    ? createProposalBatch(state, conversation.id, result.proposals)
    : []
  const assistant = addMessage(state, conversation.id, 'assistant', result.reply, {
    kind: 'creation',
    proposalIds: proposals.map((item) => item.id),
    analysis: (result as any).analysis || null,
    ...((result as any).meta || {}),
  })
  addEvent(state, {
    type: 'creation_ai_reply',
    category: 'creation',
    summary:
      proposals.length > 0
        ? `AI 生成 ${proposals.length} 条待审批提案`
        : 'AI 追问了补充信息',
    detail: {
      question: content,
      reply: result.reply,
      proposals: proposals.map((item) => proposalContext(state, item)),
    },
    conversationId: conversation.id,
    proposalId: null,
    nodeId: null,
  })
  await persist(state)
  return { userMessage, assistant, proposals }
}

async function lookupMessage(
  state: StaticState,
  conversation: Conversation,
  question: string,
) {
  const userMessage = addMessage(state, conversation.id, 'user', question, { kind: 'ask' })
  if (conversation.title === '提问') conversation.title = question.slice(0, 32)
  await persist(state)
  let result
  if (configuredAi(state).mode === 'deepseek') {
    result = await realAnswer(state, conversation, question)
  } else if (configuredAi(state).mode === 'demo') {
    const ranked = searchApproved(activeMethods(state), question, {
      limit: 4,
      threshold: 6,
    })
    result = demoAnswer(question, ranked)
    ;(result as any).meta = { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false }
  } else {
    throw new Error('请先配置 DeepSeek API 密钥')
  }
  if (!result) {
    result = {
      found: false,
      answer:
        '我查了当前已批准的最新版方法论，还没有找到能够回答这个问题的记录。你可以把这次想到的方法交给 AI 整理。',
      usedIds: [],
      nodes: [],
    }
  }
  const sources = result.nodes.map((node) => sourceReference(node, 1))
  const mustChecks = requiredChecksForNodes(result.nodes)
  const assistant = addMessage(state, conversation.id, 'assistant', result.answer, {
    kind: 'lookup',
    found: result.found,
    sources,
    mustChecks,
    usedSourceIds: result.usedIds,
    modelMode: configuredAi(state).mode,
    ...((result as any).meta || {}),
  })
  addEvent(state, {
    type: result.found ? 'lookup_answered' : 'lookup_not_found',
    category: 'lookup',
    summary: result.found
      ? `提问「${question.slice(0, 32)}」命中 ${sources.length} 条已批准方法`
      : `提问「${question.slice(0, 32)}」：库中还没有记录`,
    detail: {
      question,
      answer: result.answer,
      found: result.found,
      sources,
      mustChecks,
      usedSourceIds: sources.map((source) => source.id),
      modelMode: configuredAi(state).mode,
      ...((result as any).meta || {}),
    },
    conversationId: conversation.id,
    proposalId: null,
    nodeId: null,
  })
  await persist(state)
  return { userMessage, assistant, sources, mustChecks, found: result.found }
}

async function checkMessage(state: StaticState, conversation: Conversation, draft: string) {
  const userMessage = addMessage(state, conversation.id, 'user', draft, { kind: 'check' })
  if (conversation.title === '检查一份草稿') {
    conversation.title = `检查：${draft.replace(/\s+/g, ' ').slice(0, 26)}`
  }
  await persist(state)
  let result
  if (configuredAi(state).mode === 'deepseek') {
    result = await realCheck(state, draft)
  } else if (configuredAi(state).mode === 'demo') {
    const ranked = searchApproved(activeMethods(state), draft, {
      limit: 4,
      threshold: 2.4,
    })
    result = demoCheck(draft, ranked)
    ;(result as any).meta = { provider: 'demo', model: '演示规则（非模型）', latencyMs: 0, thinking: false }
  } else {
    throw new Error('请先配置 DeepSeek API 密钥')
  }
  if (!result) {
    result = {
      found: false,
      answer:
        '我没有从已批准的方法里找到能用来检查这份草稿的内容，因此不会用外部通用模板冒充你的方法。',
      usedIds: [],
      nodes: [],
      covered: [],
      missing: [],
      unclear: [],
      extraSuggestions: [],
    }
  }
  const sources = result.nodes.map((node) => sourceReference(node, 1))
  const assistant = addMessage(state, conversation.id, 'assistant', result.answer, {
    kind: 'check',
    found: result.found,
    sources,
    usedSourceIds: result.usedIds,
    covered: result.covered,
    missing: result.missing,
    unclear: result.unclear,
    extraSuggestions: result.extraSuggestions,
    modelMode: configuredAi(state).mode,
    ...((result as any).meta || {}),
  })
  addEvent(state, {
    type: 'draft_checked',
    category: 'check',
    summary: `检查草稿：发现 ${result.missing.length} 项缺口、${result.unclear.length} 项信息不足`,
    detail: {
      question: draft,
      answer: result.answer,
      found: result.found,
      sources,
      covered: result.covered,
      missing: result.missing,
      unclear: result.unclear,
      extraSuggestions: result.extraSuggestions,
      modelMode: configuredAi(state).mode,
      ...((result as any).meta || {}),
    },
    conversationId: conversation.id,
    proposalId: null,
    nodeId: null,
  })
  await persist(state)
  return {
    userMessage,
    assistant,
    sources,
    found: result.found,
    covered: result.covered,
    missing: result.missing,
    unclear: result.unclear,
  }
}

function clientAfterForProposal(
  proposal: Proposal,
  incoming: NodeSnapshot,
  parentOverride?: string | null,
) {
  if (proposal.action === 'move') {
    return {
      ...proposal.before!,
      parent_id:
        parentOverride !== undefined ? parentOverride : incoming.parent_id ?? null,
      position: Number.isFinite(incoming.position)
        ? incoming.position!
        : proposal.after.position,
    }
  }
  if (proposal.action === 'delete') return proposal.after
  if (proposal.action === 'merge') {
    return {
      ...proposal.after,
      ...incoming,
      source_node_id: proposal.after.source_node_id,
      source_title: proposal.after.source_title,
    }
  }
  return {
    ...proposal.after,
    ...incoming,
    title: asString(incoming.title || proposal.after.title),
    content: normalizeContent(incoming.content || proposal.after.content),
  }
}

async function handleRequest<T>(
  state: StaticState,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const url = new URL(path, 'https://method-vault.local')
  const pathname = url.pathname
  const method = (init?.method || 'GET').toUpperCase()
  const body =
    init?.body && typeof init.body === 'string'
      ? JSON.parse(init.body)
      : ({} as Record<string, any>)
  let match: RegExpMatchArray | null

  if (method === 'GET' && pathname === '/api/health') {
    return healthResponse(state) as T
  }
  if (method === 'GET' && pathname === '/api/sync/status') {
    const settings = await getSyncSettings()
    return {
      configured: Boolean(settings.deviceToken),
      endpoint: settings.endpoint,
      deviceName: settings.deviceName,
      lastRevision: settings.lastRevision,
      lastSyncAt: settings.lastSyncAt,
      dirty: settings.dirty,
      syncing: Boolean(syncRunning),
    } as T
  }
  if (method === 'POST' && pathname === '/api/sync/pair') {
    const endpoint = (asString(body.endpoint) || DEFAULT_SYNC_ENDPOINT).replace(/\/+$/, '')
    const deviceName = asString(body.deviceName) || 'Mac'
    const code = asString(body.code).toUpperCase()
    if (!code) throw new StaticHttpError('请输入配对码')
    try {
      const paired = await syncRequest(
        { ...defaultSyncSettings(), endpoint },
        '/v1/pair',
        {
          method: 'POST',
          body: JSON.stringify({ code, deviceName }),
        },
        '',
      )
      const hasLocalData =
        state.nodes.length + state.conversations.length + state.messages.length > 0
      const settings: SyncSettings = {
        ...defaultSyncSettings(),
        endpoint,
        deviceId: paired.deviceId,
        deviceToken: paired.deviceToken,
        deviceName,
        dirty: hasLocalData,
        lastRevision: 0,
      }
      await saveSyncSettings(settings)
      startAutoSync()
      await syncNow()
      return {
        status: {
          configured: true,
          endpoint,
          deviceName,
          lastRevision: settings.lastRevision,
          lastSyncAt: settings.lastSyncAt,
          dirty: settings.dirty,
        },
      } as T
    } catch (cause) {
      if (cause instanceof StaticHttpError) throw cause
      throw new StaticHttpError('无法连接同步服务，请检查网络后重试', 502)
    }
  }
  if (method === 'POST' && pathname === '/api/sync/pair-code') {
    const settings = await getSyncSettings()
    if (!settings.deviceToken) throw new StaticHttpError('请先连接同步')
    return (await syncRequest(settings, '/v1/pair-code', {
      method: 'POST',
      body: '{}',
    })) as T
  }
  if (method === 'POST' && pathname === '/api/sync/now') {
    await syncNow()
    const settings = await getSyncSettings()
    return {
      lastRevision: settings.lastRevision,
      lastSyncAt: settings.lastSyncAt,
      dirty: settings.dirty,
    } as T
  }
  if (method === 'POST' && pathname === '/api/sync/disconnect') {
    await saveSyncSettings(defaultSyncSettings())
    return { configured: false } as T
  }
  if (method === 'GET' && pathname === '/api/stats') {
    return healthResponse(state).stats as T
  }
  if (method === 'GET' && pathname === '/api/methods') {
    return { methods: activeMethods(state) } as T
  }
  if (method === 'GET' && (match = pathname.match(/^\/api\/methods\/([^/]+)$/))) {
    const node = getNode(state, match[1])
    if (!node) throw new StaticHttpError('没有找到这条方法', 404)
    return {
      method: node,
      children: activeMethods(state).filter((item) => item.parentId === node.id),
      versions: state.nodeVersions
        .filter((item) => item.nodeId === node.id)
        .sort((a, b) => b.version - a.version),
    } as T
  }
  if (method === 'GET' && pathname === '/api/conversations') {
    const mode = url.searchParams.get('mode')
    const conversations = [...state.conversations]
      .filter((item) => !mode || item.mode === mode)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return { conversations } as T
  }
  if (method === 'POST' && pathname === '/api/conversations') {
    const mode = asString(body.mode) || 'create'
    const defaultTitle = mode === 'ask' ? '提问' : mode === 'check' ? '检查一份草稿' : '新建方法'
    return {
      conversation: createConversationState(state, mode, asString(body.title) || defaultTitle),
    } as T
  }
  if (method === 'GET' && (match = pathname.match(/^\/api\/conversations\/([^/]+)$/))) {
    const conversation = state.conversations.find((item) => item.id === match![1])
    if (!conversation) throw new StaticHttpError('对话不存在', 404)
    return {
      conversation,
      messages: conversationMessageList(state, conversation.id),
      proposals: state.proposals
        .filter((item) => item.conversationId === conversation.id)
        .map((item) => proposalContext(state, item)),
    } as T
  }
  if (
    method === 'POST' &&
    (match = pathname.match(/^\/api\/conversations\/([^/]+)\/messages$/))
  ) {
    const conversation = state.conversations.find((item) => item.id === match![1])
    if (!conversation) throw new StaticHttpError('对话不存在', 404)
    const content = asString(body.content)
    const attachmentIds = Array.isArray(body.attachmentIds)
      ? body.attachmentIds.filter((id: unknown) => typeof id === 'string')
      : []
    const attachments = attachmentIds
      .map((id: string) => state.attachments.find((item) => item.id === id))
      .filter(Boolean) as Attachment[]
    if (!content && !attachments.length) {
      throw new StaticHttpError('请先写下你想说的话、导入 PDF，或要检查的内容')
    }
    const displayContent =
      content || `请整理这些 PDF：${attachments.map((item) => item.name).join('、')}`
    const modelContent = [
      content,
      ...attachments.map(
        (item) =>
          `\n\n[PDF 附件：${item.name}，共 ${item.pageCount} 页]\n${item.ocrText}`,
      ),
    ]
      .filter(Boolean)
      .join('\n')
    const publicAttachments = attachments.map((item) => ({
      id: item.id,
      name: item.name,
      size: item.size,
      mime: item.mime,
      pageCount: item.pageCount,
      importedAt: item.importedAt,
      downloadUrl: item.downloadUrl,
    }))
    try {
      const isBatchCreate =
        conversation.mode === 'create' &&
        (attachments.length > 0 ||
          displayContent.length > 500)
      const result =
        conversation.mode === 'create'
          ? isBatchCreate
            ? await batchCreationMessage(state, conversation, displayContent, {
                attachments: publicAttachments,
                modelContent,
              })
            : await creationMessage(state, conversation, displayContent, {
                attachments: publicAttachments,
                modelContent,
              })
          : conversation.mode === 'ask'
            ? await lookupMessage(state, conversation, content)
            : await checkMessage(state, conversation, content)
      return {
        ...(result as Record<string, unknown>),
        conversation,
        ...(conversation.mode === 'create'
          ? {
              proposals: ((result as any).proposals || []).map((item: Proposal) =>
                proposalContext(state, item),
              ),
              draft: (result as any).draft || null,
            }
          : {}),
      } as T
    } catch (error) {
      const message = error instanceof Error ? error.message : '模型调用失败'
      throw new StaticHttpError(message, 502, { error: message })
    }
  }
  if (method === 'GET' && pathname === '/api/proposals') {
    const status = url.searchParams.get('status')
    const conversationId = url.searchParams.get('conversationId')
    return {
      proposals: [...state.proposals]
        .filter(
          (item) =>
            (!status || item.status === status) &&
            (!conversationId || item.conversationId === conversationId),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((item) => proposalContext(state, item)),
    } as T
  }
  if (method === 'PATCH' && (match = pathname.match(/^\/api\/proposals\/([^/]+)$/))) {
    const proposal = findProposal(state, match[1])
    if (!proposal) throw new StaticHttpError('提案不存在', 404)
    let after: NodeSnapshot
    if (proposal.action === 'create') {
      const incoming = body.after && typeof body.after === 'object' ? body.after : {}
      after = {
        ...proposal.after,
        ...incoming,
        title: asString(incoming.title ?? proposal.after.title),
        parent_id: Object.hasOwn(incoming, 'parent_id')
          ? incoming.parent_id
          : proposal.after.parent_id,
        content: normalizeContent(incoming.content ?? proposal.after.content),
      }
      if (!after.title) throw new StaticHttpError('方法标题不能为空')
    } else {
      after = clientAfterForProposal(proposal, body.after, body.parentId)
    }
    const updated = updateProposalState(state, proposal.id, {
      title: body.title,
      rationale: body.rationale,
      after,
    })
    await persist(state)
    return { proposal: proposalContext(state, updated) } as T
  }
  if (
    method === 'POST' &&
    (match = pathname.match(/^\/api\/proposals\/([^/]+)\/approve$/))
  ) {
    let proposal = findProposal(state, match[1])
    if (!proposal) throw new StaticHttpError('提案不存在', 404)
    if (body.after) {
      const after =
        proposal.action === 'create'
          ? {
              ...proposal.after,
              ...body.after,
              title: asString(body.after.title),
              content: normalizeContent(body.after.content),
            }
          : clientAfterForProposal(proposal, body.after, body.parentId)
      proposal = updateProposalState(state, proposal.id, {
        title: body.title,
        rationale: body.rationale,
        after,
      })
    }
    proposal = approveProposalState(state, proposal.id)
    await persist(state)
    return {
      proposal: proposalContext(state, proposal),
      node: proposal.resultNodeId ? getNode(state, proposal.resultNodeId) : null,
    } as T
  }
  if (
    method === 'POST' &&
    (match = pathname.match(/^\/api\/proposals\/([^/]+)\/reject$/))
  ) {
    const proposal = findProposal(state, match[1])
    if (!proposal) throw new StaticHttpError('提案不存在', 404)
    const feedback = asString(body.feedback)
    if (!feedback) {
      throw new StaticHttpError('请写下哪里需要修改，AI 会根据这段意见继续调整。')
    }
    const conversation = state.conversations.find(
      (item) => item.id === proposal.conversationId,
    )!
    const rejected = rejectProposalState(state, proposal.id, feedback)
    const userMessage = addMessage(
      state,
      conversation.id,
      'user',
      `对「${proposal.title}」的修改意见：${feedback}`,
      { kind: 'rejection-feedback', proposalId: proposal.id },
    )
    await persist(state)
    try {
      const result = await reviseOutput(state, conversation, proposal, feedback)
      const proposals = result.proposals.length
        ? createProposalBatch(state, conversation.id, result.proposals, proposal.id)
        : []
      const assistant = addMessage(state, conversation.id, 'assistant', result.reply, {
        kind: 'creation',
        revisionOf: proposal.id,
        proposalIds: proposals.map((item) => item.id),
        analysis: (result as any).analysis || null,
        ...((result as any).meta || {}),
      })
      addEvent(state, {
        type: 'proposal_revised',
        category: 'creation',
        summary: `根据退回意见重新生成了 ${proposals.length} 条提案`,
        detail: {
          rejectedProposalId: proposal.id,
          feedback,
          reply: result.reply,
          proposals: proposals.map((item) => proposalContext(state, item)),
        },
        conversationId: conversation.id,
        proposalId: proposal.id,
        nodeId: null,
      })
      await persist(state)
      return {
        rejected: proposalContext(state, rejected),
        userMessage,
        assistant,
        proposals: proposals.map((item) => proposalContext(state, item)),
        conversation,
      } as T
    } catch (error) {
      const message =
        error instanceof Error
          ? `提案已退回，但 AI 这次没有成功改出新版：${error.message}。`
          : '提案已退回，但 AI 暂时没有成功改出新版'
      throw new StaticHttpError(message, 502, {
        error: message,
        rejected: proposalContext(state, rejected),
      })
    }
  }
  if (method === 'GET' && pathname === '/api/drafts') {
    const status = url.searchParams.get('status')
    return {
      drafts: state.treeDrafts.filter(
        (item) => !status || item.status === status,
      ),
    } as T
  }
  if (method === 'GET' && (match = pathname.match(/^\/api\/drafts\/([^/]+)$/))) {
    const draft = state.treeDrafts.find((item) => item.id === match![1])
    if (!draft) throw new StaticHttpError('草稿不存在', 404)
    return { draft, methods: activeMethods(state) } as T
  }
  if (
    method === 'POST' &&
    (match = pathname.match(/^\/api\/drafts\/([^/]+)\/structure\/approve$/))
  ) {
    const draft = state.treeDrafts.find((item) => item.id === match![1])
    if (!draft) throw new StaticHttpError('草稿不存在', 404)
    await approveDraftStructure(state, draft)
    return { draft, methods: activeMethods(state) } as T
  }
  if (
    method === 'POST' &&
    (match = pathname.match(/^\/api\/drafts\/([^/]+)\/structure\/revise$/))
  ) {
    const draft = state.treeDrafts.find((item) => item.id === match![1])
    const feedback = asString(body.feedback)
    if (!draft || !feedback) throw new StaticHttpError('请填写结构修改意见')
    await reviseDraftStructure(state, draft, feedback)
    return { draft } as T
  }
  if (
    method === 'POST' &&
    (match = pathname.match(/^\/api\/drafts\/([^/]+)\/nodes\/([^/]+)\/(approve|revise)$/))
  ) {
    const draft = state.treeDrafts.find((item) => item.id === match![1])
    if (!draft) throw new StaticHttpError('草稿不存在', 404)
    if (match[3] === 'approve') {
      await approveDraftNode(state, draft, match[2])
    } else {
      const feedback = asString(body.feedback)
      if (!feedback) throw new StaticHttpError('请填写修改意见')
      await reviseDraftNode(state, draft, match[2], feedback)
    }
    return { draft, methods: activeMethods(state) } as T
  }
  if (method === 'GET' && pathname === '/api/approvals') {
    const decision = url.searchParams.get('decision')
    return {
      approvals: state.approvalLogs.filter(
        (item) => !decision || item.decision === decision,
      ),
    } as T
  }
  if (method === 'GET' && pathname === '/api/history') {
    const category = url.searchParams.get('category')
    const query = (url.searchParams.get('q') || '').toLowerCase()
    return {
      events: state.events.filter((item) => {
        if (category && item.category !== category) return false
        if (!query) return true
        return `${item.summary} ${JSON.stringify(item.detail)}`
          .toLowerCase()
          .includes(query)
      }),
    } as T
  }
  if (method === 'PUT' && pathname === '/api/settings/model') {
    const mode = ['auto', 'demo', 'deepseek'].includes(body.mode)
      ? body.mode
      : state.model.mode
    state.model.mode = mode
    if (Object.hasOwn(body, 'apiKey') && typeof body.apiKey === 'string') {
      state.model.apiKey = body.apiKey.trim()
    }
    if (asString(body.model)) state.model.model = asString(body.model)
    if (asString(body.baseUrl)) {
      state.model.baseUrl = asString(body.baseUrl).replace(/\/+$/, '')
    }
    await persist(state)
    return { ai: configuredAi(state), health: healthResponse(state) } as T
  }
  if (method === 'POST' && pathname === '/api/model/probe') {
    if (body.apiKey && typeof body.apiKey === 'string') {
      state.model.apiKey = body.apiKey.trim()
    }
    if (body.mode) state.model.mode = body.mode
    if (body.model) state.model.model = body.model
    if (body.baseUrl) state.model.baseUrl = body.baseUrl.replace(/\/+$/, '')
    await persist(state)
    const result = await callDeepSeek(
      state,
      [
        { role: 'system', content: '只回复 OK，不要输出其他内容。' },
        { role: 'user', content: '连接检查' },
      ],
      { jsonMode: false, maxTokens: 32, thinking: false, timeoutMs: 30000 },
    )
    return {
      ok: true,
      message: `DeepSeek 鉴权与生成正常（${(result.meta.latencyMs / 1000).toFixed(1)} 秒）。`,
      model: result.meta.model,
      latencyMs: result.meta.latencyMs,
    } as T
  }
  throw new StaticHttpError(`录制版暂不支持接口：${method} ${pathname}`, 404)
}

export async function staticRequest<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const state = await getState()
  return handleRequest<T>(state, path, init)
}
