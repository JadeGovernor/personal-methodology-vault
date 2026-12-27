export type Entry = {
  id: string
  text: string
  required?: boolean
}

export type MethodContent = {
  whenToUse: string
  coreLogic: string
  steps: Entry[]
  pitfalls: Entry[]
  checks: Entry[]
  examples: Entry[]
}

export type PathItem = {
  id: string
  title: string
}

export type MethodNode = {
  id: string
  parentId: string | null
  position: number
  title: string
  content: MethodContent
  status: 'active' | 'trashed'
  version: number
  createdAt: string
  updatedAt: string
  path: PathItem[]
}

export type NodeSnapshot = {
  title: string
  parent_id: string | null
  position?: number
  content: MethodContent
  source_node_id?: string
  source_title?: string
  status?: string
  path?: PathItem[]
}

export type ProposalAction = 'create' | 'update' | 'move' | 'delete' | 'merge'
export type ProposalStatus = 'pending' | 'approved' | 'rejected'

export type ProposalDependency = {
  id: string
  title: string
  status: ProposalStatus
  resultNodeId: string | null
  afterTitle?: string
}

export type Proposal = {
  id: string
  conversationId: string
  action: ProposalAction
  title: string
  rationale: string
  targetNodeId: string | null
  before: NodeSnapshot | null
  after: NodeSnapshot
  status: ProposalStatus
  tempKey: string | null
  dependsOn: string[]
  resultNodeId: string | null
  replacesProposalId: string | null
  revision: number
  createdAt: string
  updatedAt: string
  decidedAt: string | null
  targetPath?: PathItem[]
  destinationPath?: PathItem[]
  dependencies?: ProposalDependency[]
  review?: {
    understood?: string
    corrections?: string[]
    supplements?: string[]
    uncertainties?: string[]
  }
}

export type AnalysisResult = {
  understood?: string
  structure?: string[]
  corrections?: Array<{ original?: string; correction?: string; reason?: string }>
  supplements?: Array<{ point?: string; reason?: string; kind?: string }>
  uncertainties?: string[]
}

export type Attachment = {
  id: string
  name: string
  size: number
  mime: string
  pageCount: number
  importedAt: string
  ocrText?: string
  pages?: Array<{ index: number; text: string; finishReason?: string }>
  downloadUrl?: string
}

export type DraftMethodContent = {
  background: string
  objective: string
  steps: Array<{ id: string; title: string; text: string }>
  cases: Entry[]
  supplements: string[]
  status: 'pending' | 'approved'
  feedback?: string
}

export type DraftTreeNode = {
  id: string
  parentRef: string | null
  formalParentId: string | null
  title: string
  kind: 'branch' | 'method'
  reason: string
  formalNodeId?: string | null
  content?: DraftMethodContent
}

export type TreeDraft = {
  id: string
  conversationId: string
  status: 'structure_pending' | 'content_pending' | 'completed' | 'discarded'
  nodes: DraftTreeNode[]
  analysis: AnalysisResult | null
  reply: string
  sourceInput?: string
  structureFeedback?: string
  createdAt: string
  updatedAt: string
}

export type MessageMetadata = {
  kind?: 'creation' | 'lookup' | 'check' | 'ask' | string
  found?: boolean
  sources?: SourceReference[]
  usedSourceIds?: string[]
  mustChecks?: Array<{ sourceId: string; text: string }>
  covered?: CheckFinding[]
  missing?: CheckFinding[]
  unclear?: CheckFinding[]
  extraSuggestions?: string[]
  proposalIds?: string[]
  modelMode?: string
  provider?: string
  model?: string
  latencyMs?: number
  thinking?: boolean
  finishReason?: string | null
  analysis?: AnalysisResult | null
  attachments?: Attachment[]
  [key: string]: unknown
}

export type Message = {
  id: string
  conversationId: string
  role: 'user' | 'assistant'
  content: string
  metadata: MessageMetadata
  createdAt: string
}

export type Conversation = {
  id: string
  mode: 'create' | 'ask' | 'check'
  title: string
  createdAt: string
  updatedAt: string
}

export type SourceReference = {
  id: string
  title: string
  path: PathItem[]
  version: number
  score: number | null
  requiredChecks?: Array<{ id: string; text: string }>
}

export type CheckFinding = {
  sourceId: string
  check: string
  evidence?: string
  reason?: string
  suggestion?: string
  question?: string
}

export type NodeVersion = {
  id: string
  nodeId: string
  version: number
  snapshot: MethodNode
  changeType: string
  reason: string
  createdAt: string
}

export type HistoryEvent = {
  id: string
  type: string
  category: 'creation' | 'lookup' | 'check' | 'approval' | 'change'
  summary: string
  detail: Record<string, unknown>
  conversationId: string | null
  proposalId: string | null
  nodeId: string | null
  createdAt: string
}

export type ApprovalLog = {
  id: string
  proposalId: string
  decision: 'approved' | 'rejected'
  note: string
  snapshot: {
    proposal?: Proposal
    resultNode?: MethodNode | null
    resultNodeId?: string | null
  }
  createdAt: string
  proposal: Proposal | null
}

export type AiConfig = {
  mode: 'deepseek' | 'demo' | 'unconfigured'
  preference?: 'auto' | 'demo' | 'deepseek'
  configured: boolean
  label: string
  model: string
  baseUrl: string
}

export type Health = {
  ok: boolean
  app: string
  runtime?: 'server' | 'static'
  ai: AiConfig
  dataDir: string
  stats: {
    methods: number
    pending: number
    conversations: number
    approvals: number
  }
  serverTime: string
}

export type View = 'knowledge' | 'create' | 'history' | 'approvals'
