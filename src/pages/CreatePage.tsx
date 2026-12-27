import { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  CornerDownLeft,
  FileEdit,
  FileText,
  History,
  Lightbulb,
  ListPlus,
  LoaderCircle,
  MapPin,
  MessageSquarePlus,
  PanelRightClose,
  Paperclip,
  PenLine,
  Plus,
  Send,
  ShieldCheck,
  Split,
  User,
  X,
} from 'lucide-react'
import { api, ApiError } from '../api'
import type {
  Conversation,
  Attachment,
  AnalysisResult,
  Message,
  MethodNode,
  Proposal,
} from '../types'
import {
  actionMeta,
  changedCount,
  cn,
  formatDateTime,
  pathLabel,
  proposalDestinationLabel,
} from '../utils'
import { ProposalDrawer } from '../components/ProposalDrawer'
import { importPdfFile, openAttachment } from '../files'

type Props = {
  methods: MethodNode[]
  onDataChanged: () => void
  onNotify: (message: string, tone?: 'success' | 'error' | 'info') => void
  onOpenDraft: (draftId: string) => void
}

type DraftPatch = {
  title: string
  rationale: string
  after: Proposal['after']
}

const starterPrompts = [
  {
    icon: Lightbulb,
    label: '从模糊想法开始',
    text: '写 PRD 时我总忘了想失败场景和兜底',
  },
  {
    icon: FileEdit,
    label: '把草稿改顺手',
    text: '我想把这份 PRD 草稿整理成以后能复用的方法',
  },
  {
    icon: Split,
    label: '拆开混杂旧笔记',
    text: '我粘贴一段旧笔记，请按内容边界拆开并建议归位',
  },
]

function BatchAnalysis({ analysis }: { analysis: AnalysisResult }) {
  const structure = analysis.structure || []
  const corrections = analysis.corrections || []
  const supplements = analysis.supplements || []
  const uncertainties = analysis.uncertainties || []
  if (!analysis.understood && !structure.length && !corrections.length && !supplements.length) {
    return null
  }
  return (
    <div className="batch-analysis">
      {analysis.understood && (
        <div>
          <strong>我理解到的核心</strong>
          <p>{analysis.understood}</p>
        </div>
      )}
      {structure.length > 0 && (
        <div>
          <strong>整理出的结构</strong>
          <ol>
            {structure.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ol>
        </div>
      )}
      {corrections.length > 0 && (
        <div>
          <strong>纠正</strong>
          {corrections.map((item, index) => (
            <p key={index}>
              {item.original ? `${item.original} → ` : ''}
              {item.correction}
              {item.reason ? `。${item.reason}` : ''}
            </p>
          ))}
        </div>
      )}
      {supplements.length > 0 && (
        <div>
          <strong>AI 补全</strong>
          {supplements.map((item, index) => (
            <p key={index}>
              {item.point}
              {item.reason ? `。${item.reason}` : ''}
            </p>
          ))}
        </div>
      )}
      {uncertainties.length > 0 && (
        <div>
          <strong>仍需确认</strong>
          {uncertainties.map((item, index) => (
            <p key={index}>{item}</p>
          ))}
        </div>
      )}
    </div>
  )
}

export function CreatePage({ methods, onDataChanged, onNotify, onOpenDraft }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([])
  const [pending, setPending] = useState<Proposal[]>([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [loadingPage, setLoadingPage] = useState(true)
  const [drawerProposal, setDrawerProposal] = useState<Proposal | null>(null)
  const [error, setError] = useState('')
  const [busyDirectId, setBusyDirectId] = useState<string | null>(null)
  const [approvalOpen, setApprovalOpen] = useState(true)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [importingPdf, setImportingPdf] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const loadConversation = async (id: string) => {
    const result = await api<{ messages: Message[] }>(`/api/conversations/${id}`)
    setMessages(result.messages)
  }

  const refreshAll = async (preferredId?: string | null) => {
    const [convResult, proposalResult] = await Promise.all([
      api<{ conversations: Conversation[] }>('/api/conversations?mode=create'),
      api<{ proposals: Proposal[] }>('/api/proposals?status=pending'),
    ])
    setConversations(convResult.conversations)
    setPending(proposalResult.proposals)

    const preferred = preferredId ?? selectedId
    const stored = localStorage.getItem('method-vault-create-conv')
    const candidate =
      [preferred, stored].find(
        (id): id is string =>
          Boolean(id) && convResult.conversations.some((item) => item.id === id),
      ) || proposalResult.proposals[0]?.conversationId || convResult.conversations[0]?.id || null
    if (candidate) {
      setSelectedId(candidate)
      localStorage.setItem('method-vault-create-conv', candidate)
      await loadConversation(candidate)
    } else {
      setSelectedId(null)
      setMessages([])
    }
    return proposalResult.proposals
  }

  useEffect(() => {
    let cancelled = false
    setLoadingPage(true)
    const stored = localStorage.getItem('method-vault-create-conv')
    Promise.all([
      api<{ conversations: Conversation[] }>('/api/conversations?mode=create'),
      api<{ proposals: Proposal[] }>('/api/proposals?status=pending'),
    ])
      .then(async ([convResult, proposalResult]) => {
        if (cancelled) return
        setConversations(convResult.conversations)
        setPending(proposalResult.proposals)
        const candidate =
          convResult.conversations.find((item) => item.id === stored)?.id ||
          proposalResult.proposals[0]?.conversationId ||
          convResult.conversations[0]?.id ||
          null
        if (!candidate) return
        setSelectedId(candidate)
        localStorage.setItem('method-vault-create-conv', candidate)
        const detail = await api<{ messages: Message[] }>(`/api/conversations/${candidate}`)
        if (!cancelled) setMessages(detail.messages)
      })
      .catch((requestError) => {
        if (!cancelled) {
          setError(requestError instanceof Error ? requestError.message : '读取对话失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPage(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    })
    return () => cancelAnimationFrame(frame)
  }, [messages, sending])

  useEffect(() => {
    if (pending.length > 0) setApprovalOpen(true)
  }, [pending.length])

  useEffect(() => {
    if (!drawerProposal) return
    const latest = pending.find((item) => item.id === drawerProposal.id)
    if (latest) setDrawerProposal(latest)
    else setDrawerProposal(null)
  }, [pending])

  const chooseConversation = async (id: string) => {
    setSelectedId(id)
    localStorage.setItem('method-vault-create-conv', id)
    setError('')
    try {
      await loadConversation(id)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '读取对话失败')
    }
  }

  const newConversation = () => {
    setSelectedId(null)
    setMessages([])
    setDraft('')
    setError('')
    setAttachments([])
    localStorage.removeItem('method-vault-create-conv')
    requestAnimationFrame(() => composerRef.current?.focus())
  }

  const handlePdfFiles = async (files: FileList | File[]) => {
    const selected = Array.from(files)
    for (const file of selected) {
      setImportingPdf(file.name)
      setError('')
      try {
        const attachment = await importPdfFile(file)
        setAttachments((current) => {
          if (current.some((item) => item.id === attachment.id)) return current
          return [...current, attachment]
        })
      } catch (requestError) {
        setError(
          requestError instanceof Error
            ? `${file.name}：${requestError.message}`
            : `${file.name} 导入失败`,
        )
      } finally {
        setImportingPdf('')
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const send = async () => {
    const content = draft.trim()
    if ((!content && attachments.length === 0) || sending || importingPdf) return
    setSending(true)
    setError('')
    try {
      let conversationId = selectedId
      if (!conversationId) {
        const created = await api<{ conversation: Conversation }>('/api/conversations', {
          method: 'POST',
          body: JSON.stringify({ mode: 'create' }),
        })
        conversationId = created.conversation.id
        setSelectedId(conversationId)
        localStorage.setItem('method-vault-create-conv', conversationId)
      }
      const result = await api<{ draft?: { id: string } }>(`/api/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({
          content,
          attachmentIds: attachments.map((item) => item.id),
        }),
      })
      setDraft('')
      setAttachments([])
      await refreshAll(conversationId)
      onDataChanged()
      if (result.draft) {
        onOpenDraft(result.draft.id)
        return
      }
    } catch (requestError) {
      setDraft(content)
      setError(requestError instanceof Error ? requestError.message : '发送失败')
    } finally {
      setSending(false)
    }
  }

  const directApprove = async (proposal: Proposal) => {
    setBusyDirectId(proposal.id)
    try {
      const result = await api<{ node: MethodNode | null }>(
        `/api/proposals/${proposal.id}/approve`,
        { method: 'POST', body: '{}' },
      )
      await refreshAll(selectedId)
      onDataChanged()
      onNotify(
        result.node
          ? `已写入「${result.node.title}」，现在可以在知识地图里看到`
          : '已按提案写入正式树',
      )
    } catch (requestError) {
      onNotify(requestError instanceof Error ? requestError.message : '批准失败', 'error')
    } finally {
      setBusyDirectId(null)
    }
  }

  const saveProposal = async (id: string, patch: DraftPatch) => {
    try {
      await api(`/api/proposals/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      })
      await refreshAll(selectedId)
      onDataChanged()
      onNotify('修改已保存到待审批，还没有写入正式树')
      return true
    } catch (requestError) {
      onNotify(requestError instanceof Error ? requestError.message : '保存失败', 'error')
      return false
    }
  }

  const approveProposal = async (id: string, patch: DraftPatch) => {
    try {
      const result = await api<{ node: MethodNode | null }>(
        `/api/proposals/${id}/approve`,
        {
          method: 'POST',
          body: JSON.stringify(patch),
        },
      )
      await refreshAll(selectedId)
      onDataChanged()
      setDrawerProposal(null)
      onNotify(
        result.node
          ? `已写入「${result.node.title}」，地图与检索已经更新`
          : '已按提案写入正式树',
      )
      return true
    } catch (requestError) {
      onNotify(requestError instanceof Error ? requestError.message : '批准失败', 'error')
      return false
    }
  }

  const rejectProposal = async (id: string, feedback: string) => {
    try {
      await api(`/api/proposals/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ feedback }),
      })
      await refreshAll(selectedId)
      onDataChanged()
      setDrawerProposal(null)
      onNotify('旧提案已记入审批记录，AI 已生成新版本')
      return true
    } catch (requestError) {
      await refreshAll(selectedId).catch(() => undefined)
      onDataChanged()
      const message =
        requestError instanceof ApiError
          ? requestError.message
          : '提案已处理，但 AI 暂时没有成功改出新版'
      onNotify(message, 'error')
      if (requestError instanceof ApiError && requestError.status === 502) {
        setDrawerProposal(null)
        return false
      }
      return false
    }
  }

  const currentConversation = conversations.find((item) => item.id === selectedId)

  return (
    <main
      className={cn(
        'create-layout',
        pending.length > 0 && approvalOpen ? 'is-inspector-open' : 'is-quiet',
      )}
    >
      <section className="chat-panel panel">
        <header className="chat-header">
          <div className="chat-title-block">
            <span className="chat-orb">
              <PenLine size={18} />
            </span>
            <div>
              <span className="eyebrow">边聊边梳理</span>
              <h1>把想法整理成方法</h1>
            </div>
          </div>
          <div className="conversation-controls">
            {pending.length > 0 && (
              <button
                type="button"
                className={cn('pending-trigger', approvalOpen && 'is-active')}
                onClick={() => setApprovalOpen((value) => !value)}
                data-testid="pending-trigger"
              >
                <ClipboardList size={15} />
                待审批
                <span>{pending.length}</span>
              </button>
            )}
            <div className="conversation-select">
              <History size={15} />
              <select
                value={selectedId || ''}
                onChange={(event) => event.target.value && chooseConversation(event.target.value)}
                aria-label="切换创建对话"
              >
                <option value="">尚未保存的对话</option>
                {conversations.map((conversation) => (
                  <option key={conversation.id} value={conversation.id}>
                    {conversation.title}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </div>
            <button type="button" className="button button-secondary button-small" onClick={newConversation}>
              <Plus size={15} /> 新对话
            </button>
          </div>
        </header>

        <div className="chat-scroll" ref={scrollRef}>
          {loadingPage ? (
            <div className="chat-loading">
              <LoaderCircle size={20} className="spin" /> 正在找回你的对话…
            </div>
          ) : messages.length === 0 ? (
            <div className="chat-welcome">
              <h2>整理方法</h2>
              <p>
                粘贴一段内容，或导入 PDF。我会先理清结构、补齐遗漏，再交给你审核。
              </p>
            </div>
          ) : (
            <div className="chat-messages">
              {messages.map((message) => (
                <div
                  className={cn('chat-message', message.role === 'user' ? 'is-user' : 'is-ai')}
                  key={message.id}
                >
                  <span className="chat-avatar">
                    {message.role === 'user' ? <User size={15} /> : <Bot size={16} />}
                  </span>
                  <div className="chat-bubble">
                    <div className="chat-bubble-meta">
                      <strong>{message.role === 'user' ? '你' : '整理助手'}</strong>
                      <time>{formatDateTime(message.createdAt)}</time>
                    </div>
                    <p>{message.content}</p>
                    {message.role === 'user' &&
                      (message.metadata.attachments || []).map((attachment) => (
                        <button
                          type="button"
                          className="message-attachment"
                          key={attachment.id}
                          onClick={() => void openAttachment(attachment)}
                        >
                          <FileText size={15} />
                          <span>
                            <strong>{attachment.name}</strong>
                            <small>{attachment.pageCount} 页 · PDF</small>
                          </span>
                        </button>
                      ))}
                    {message.role === 'assistant' && message.metadata.analysis && (
                      <BatchAnalysis analysis={message.metadata.analysis} />
                    )}
                    {message.role === 'assistant' &&
                      (message.metadata.proposalIds?.length || 0) > 0 && (
                        <div className="bubble-proposal-note">
                          <CornerDownLeft size={14} />
                          生成 {message.metadata.proposalIds?.length} 项，等待审核
                        </div>
                      )}
                    {message.role === 'assistant' && message.metadata.model && (
                      <div className="response-model">
                        {message.metadata.model}
                        {typeof message.metadata.latencyMs === 'number' &&
                          message.metadata.latencyMs > 0 &&
                          ` · ${(message.metadata.latencyMs / 1000).toFixed(1)} 秒`}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {sending && (
                <div className="chat-message is-ai">
                  <span className="chat-avatar">
                    <Bot size={16} />
                  </span>
                  <div className="chat-bubble is-thinking">
                    <span className="typing-dots">
                      <i />
                      <i />
                      <i />
                    </span>
                    <p>正在读取内容、梳理结构并查漏补全…</p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="chat-composer-wrap">
          {error && (
            <div className="inline-error" role="alert">
              <AlertCircle size={15} /> {error}
            </div>
          )}
          <div className="chat-composer">
            {(attachments.length > 0 || importingPdf) && (
              <div className="composer-attachments">
                {attachments.map((attachment) => (
                  <div className="attachment-chip" key={attachment.id}>
                    <button
                      type="button"
                      className="attachment-open"
                      onClick={() => void openAttachment(attachment)}
                    >
                      <FileText size={15} />
                      <span>
                        <strong>{attachment.name}</strong>
                        <small>{attachment.pageCount} 页</small>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((current) =>
                          current.filter((item) => item.id !== attachment.id),
                        )
                      }
                      aria-label={`移除 ${attachment.name}`}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                {importingPdf && (
                  <div className="attachment-chip is-loading">
                    <LoaderCircle size={15} className="spin" />
                    <span>
                      <strong>{importingPdf}</strong>
                      <small>正在识别页面与表格…</small>
                    </span>
                  </div>
                )}
              </div>
            )}
            <textarea
              ref={composerRef}
              rows={3}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  send()
                }
              }}
              placeholder="粘贴一段内容，整理结构、补齐遗漏后交给你审核…"
              aria-label="和整理助手对话"
              data-testid="create-input"
            />
            <div className="chat-composer-bottom">
              <div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  hidden
                  onChange={(event) =>
                    event.target.files && void handlePdfFiles(event.target.files)
                  }
                />
                <button
                  type="button"
                  className="attach-button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={Boolean(importingPdf) || sending}
                  data-testid="pdf-import"
                >
                  <Paperclip size={16} /> 导入 PDF
                </button>
                <span>{draft.length > 0 ? `${draft.length} 字` : '⌘ / Ctrl + Enter'}</span>
              </div>
              <button
                type="button"
                className="button button-primary"
                onClick={send}
                disabled={(!draft.trim() && attachments.length === 0) || sending || Boolean(importingPdf)}
                data-testid="create-send"
              >
                {sending ? (
                  <LoaderCircle size={17} className="spin" />
                ) : (
                  <Send size={16} />
                )}
                发送
              </button>
            </div>
          </div>
        </div>
      </section>

      {pending.length > 0 && approvalOpen && (
      <aside className="approval-panel panel">
        <header className="approval-header">
          <div>
            <h2>
              待审批 <span>{pending.length}</span>
            </h2>
          </div>
          <div className="approval-header-mark">
            <button
              type="button"
              className="icon-button"
              onClick={() => setApprovalOpen(false)}
              aria-label="收起待审批"
            >
              <PanelRightClose size={18} />
            </button>
          </div>
        </header>

        <div className="approval-scroll">
          {pending.length === 0 ? (
            <div className="approval-empty">
              <span className="approval-empty-art">
                <ClipboardList size={27} />
              </span>
              <h3>暂时没有待审批提案</h3>
              <p>
                在左边说出一个想法，或粘贴一段旧笔记。需要调整的内容会出现在这里，等你逐条决定。
              </p>
              <div className="approval-empty-steps">
                <span>
                  <b>1</b> AI 提方案
                </span>
                <ArrowRight size={13} />
                <span>
                  <b>2</b> 你来修改
                </span>
                <ArrowRight size={13} />
                <span>
                  <b>3</b> 批准写入
                </span>
              </div>
            </div>
          ) : (
            <div className="proposal-card-list">
              {pending.map((proposal) => {
                const meta = actionMeta[proposal.action]
                const blocked = proposal.dependencies?.some(
                  (dependency) => dependency.status !== 'approved',
                )
                const count = changedCount(proposal)
                const destination = proposalDestinationLabel(proposal, methods)
                return (
                  <article
                    className="proposal-card"
                    key={proposal.id}
                    data-testid={`proposal-card-${proposal.id}`}
                  >
                    <div className="proposal-card-top">
                      <span className={`action-badge tone-${meta.tone}`}>{meta.label}</span>
                      <small>第 {proposal.revision} 版</small>
                    </div>
                    <h3>{proposal.after.title || proposal.title}</h3>
                    <div className="proposal-location">
                      <MapPin size={15} />
                      <span>
                        {proposal.action === 'move'
                          ? `${pathLabel(proposal.targetPath)} → ${destination}`
                          : proposal.action === 'create'
                            ? `写入到：${destination}`
                            : `位置：${pathLabel(proposal.targetPath)}`}
                      </span>
                    </div>
                    {proposal.review?.understood && (
                      <div className="proposal-understanding">
                        <span>我理解的核心意思</span>
                        <p>{proposal.review.understood}</p>
                      </div>
                    )}
                    {(proposal.review?.corrections?.length ||
                      proposal.review?.supplements?.length) && (
                      <div className="proposal-ai-additions">
                        {proposal.review.corrections
                          ?.slice(0, 3)
                          .map((item, index) => (
                            <span key={`c-${index}`}>纠正：{item}</span>
                          ))}
                        {proposal.review.supplements
                          ?.slice(0, 4)
                          .map((item, index) => (
                            <span key={`s-${index}`}>补全：{item}</span>
                          ))}
                      </div>
                    )}
                    {!proposal.review?.understood && (
                      <p className="proposal-reason">{proposal.rationale}</p>
                    )}
                    <div className="proposal-summary">
                      <span>
                        <CheckCircle2 size={14} />
                        {proposal.action === 'move'
                          ? '只改归属，正文保持不变'
                          : proposal.action === 'delete'
                            ? '旧版本会保留在记录中'
                            : count > 0
                              ? `共 ${count} 处内容变化`
                              : '以提案内容为准'}
                      </span>
                    </div>
                    {blocked && (
                      <div className="proposal-dependency">
                        <ListPlus size={15} />
                        需先批准建议新建的上位分支
                      </div>
                    )}
                    <footer>
                      <button
                        type="button"
                        className="button button-secondary button-small"
                        onClick={() => setDrawerProposal(proposal)}
                        data-testid="open-proposal"
                      >
                        查看详情
                      </button>
                      <button
                        type="button"
                        className="button button-primary button-small"
                        disabled={blocked || busyDirectId === proposal.id}
                        onClick={() => directApprove(proposal)}
                        data-testid="quick-approve"
                      >
                        {busyDirectId === proposal.id ? (
                          <LoaderCircle size={14} className="spin" />
                        ) : (
                          <ShieldCheck size={14} />
                        )}
                        批准并写入
                      </button>
                    </footer>
                  </article>
                )
              })}
            </div>
          )}
        </div>
      </aside>
      )}

      <ProposalDrawer
        proposal={drawerProposal}
        methods={methods}
        onClose={() => setDrawerProposal(null)}
        onSave={saveProposal}
        onApprove={approveProposal}
        onReject={rejectProposal}
      />
    </main>
  )
}
