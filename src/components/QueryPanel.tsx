import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowUp,
  Bot,
  Check,
  CheckCircle2,
  ChevronRight,
  FileSearch,
  FileText,
  ListChecks,
  Lightbulb,
  LoaderCircle,
  MapPin,
  Plus,
  Search,
  ShieldAlert,
  User,
  X,
} from 'lucide-react'
import { api } from '../api'
import type {
  CheckFinding,
  Conversation,
  Message,
  SourceReference,
} from '../types'
import { cn, formatDateTime, pathLabel } from '../utils'

type Mode = 'ask' | 'check'

type Props = {
  initialMode?: Mode
  onClose?: () => void
  onFocusNode: (id: string) => void
  onCreateMethod: () => void
  onConversationChanged: () => void
}

const suggestions = [
  '产品需求文档怎么写？',
  '研究竞品时应该先想什么？',
  '有哪些必须检查的异常处理？',
]

const conversationKey = (mode: Mode) => `method-vault-query-${mode}`

function SourceCard({
  source,
  onFocusNode,
  compact = false,
}: {
  source: SourceReference
  onFocusNode: (id: string) => void
  compact?: boolean
}) {
  return (
    <button
      type="button"
      className={cn('source-card', compact && 'is-compact')}
      onClick={() => onFocusNode(source.id)}
      data-testid={`source-${source.id}`}
    >
      <span className="source-icon">
        <MapPin size={16} />
      </span>
      <span className="source-copy">
        <strong>{source.title}</strong>
        <small>{pathLabel(source.path)}</small>
      </span>
      <span className="source-side">
        <em>v{source.version}</em>
        <ChevronRight size={15} />
      </span>
    </button>
  )
}

function FindingList({
  title,
  tone,
  items,
  sources,
  onFocusNode,
}: {
  title: string
  tone: 'covered' | 'missing' | 'unclear'
  items: CheckFinding[]
  sources: SourceReference[]
  onFocusNode: (id: string) => void
}) {
  if (!items.length) return null
  const sourceMap = new Map(sources.map((source) => [source.id, source]))
  const Icon =
    tone === 'covered' ? CheckCircle2 : tone === 'missing' ? ShieldAlert : AlertCircle
  return (
    <section className={cn('finding-group', `finding-${tone}`)}>
      <header>
        <Icon size={17} />
        <strong>{title}</strong>
        <span>{items.length}</span>
      </header>
      <div className="finding-items">
        {items.map((item, index) => {
          const source = sourceMap.get(item.sourceId)
          return (
            <article key={`${item.sourceId}-${index}`} className="finding-item">
              <div className="finding-requirement">
                <span>方法要求</span>
                <p>{item.check}</p>
              </div>
              {item.evidence && (
                <div className="finding-evidence">
                  <span>草稿依据</span>
                  <p>{item.evidence}</p>
                </div>
              )}
              {item.reason && (
                <div className="finding-reason">
                  <span>为什么</span>
                  <p>{item.reason}</p>
                </div>
              )}
              {item.suggestion && (
                <div className="finding-suggestion">
                  <Lightbulb size={15} />
                  <p>{item.suggestion}</p>
                </div>
              )}
              {item.question && (
                <div className="finding-suggestion">
                  <FileSearch size={15} />
                  <p>{item.question}</p>
                </div>
              )}
              {source && (
                <button
                  type="button"
                  className="finding-source"
                  onClick={() => onFocusNode(source.id)}
                >
                  来源：{source.title} · {pathLabel(source.path)}
                  <ChevronRight size={14} />
                </button>
              )}
            </article>
          )
        })}
      </div>
    </section>
  )
}

export function QueryPanel({
  initialMode = 'ask',
  onClose,
  onFocusNode,
  onCreateMethod,
  onConversationChanged,
}: Props) {
  const [mode, setMode] = useState<Mode>(initialMode)
  const [activeIds, setActiveIds] = useState<Record<Mode, string | null>>({
    ask: localStorage.getItem(conversationKey('ask')),
    check: localStorage.getItem(conversationKey('check')),
  })
  const [messages, setMessages] = useState<Message[]>([])
  const [askDraft, setAskDraft] = useState('')
  const [checkDraft, setCheckDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const currentDraft = mode === 'ask' ? askDraft : checkDraft
  const setCurrentDraft = mode === 'ask' ? setAskDraft : setCheckDraft
  const activeId = activeIds[mode]

  const loadMessages = async (conversationId: string) => {
    const result = await api<{ messages: Message[] }>(
      `/api/conversations/${conversationId}`,
    )
    setMessages(result.messages)
  }

  useEffect(() => {
    setError('')
    if (!activeId) {
      setMessages([])
      return
    }
    let cancelled = false
    api<{ messages: Message[]; conversation: Conversation }>(
      `/api/conversations/${activeId}`,
    )
      .then((result) => {
        if (!cancelled) setMessages(result.messages)
      })
      .catch(() => {
        if (cancelled) return
        localStorage.removeItem(conversationKey(mode))
        setActiveIds((current) => ({ ...current, [mode]: null }))
        setMessages([])
      })
    return () => {
      cancelled = true
    }
  }, [activeId, mode])

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [messages, sending, mode])

  const startNew = () => {
    localStorage.removeItem(conversationKey(mode))
    setActiveIds((current) => ({ ...current, [mode]: null }))
    setMessages([])
    setError('')
  }

  const submit = async () => {
    const content = currentDraft.trim()
    if (!content || sending) return
    setSending(true)
    setError('')
    setCurrentDraft('')
    try {
      let conversationId = activeId
      if (!conversationId) {
        const created = await api<{ conversation: Conversation }>('/api/conversations', {
          method: 'POST',
          body: JSON.stringify({ mode }),
        })
        conversationId = created.conversation.id
        localStorage.setItem(conversationKey(mode), conversationId)
        setActiveIds((current) => ({ ...current, [mode]: conversationId }))
      }
      await api(`/api/conversations/${conversationId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ content }),
      })
      await loadMessages(conversationId)
      onConversationChanged()
    } catch (requestError) {
      setCurrentDraft(content)
      setError(requestError instanceof Error ? requestError.message : '这次提问没有成功')
    } finally {
      setSending(false)
    }
  }

  const initialCopy = useMemo(
    () =>
      mode === 'ask'
        ? {
            title: '直接问，像问过去的自己',
            text: '我只从你已批准的最新版方法里找答案，并把完整路径和必查项一起交还给你。',
          }
        : {
            title: '把草稿放进来，对照你的方法查漏',
            text: '只指出与你已批准方法相关的覆盖情况、具体缺口和信息不足，不拿通用模板冒充你的方法。',
          },
    [mode],
  )

  return (
    <aside className="query-panel panel">
      <div className="query-header">
        <div>
          <span className="eyebrow">知识检索</span>
          <h2>问出你的方法</h2>
        </div>
        <div className="query-header-actions">
          <button
            type="button"
            className="button button-quiet button-small"
            onClick={startNew}
            disabled={!activeId && messages.length === 0}
          >
            <Plus size={15} /> 新提问
          </button>
          {onClose && (
            <button
              type="button"
              className="icon-button query-inline-close"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={18} />
            </button>
          )}
        </div>
      </div>
      <div className="segmented query-segmented" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'ask'}
          className={mode === 'ask' ? 'is-active' : ''}
          onClick={() => setMode('ask')}
        >
          <Search size={15} /> 问方法
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'check'}
          className={mode === 'check' ? 'is-active' : ''}
          onClick={() => setMode('check')}
        >
          <FileSearch size={15} /> 检查草稿
        </button>
      </div>

      <div className="query-scroll" ref={scrollRef}>
        {messages.length === 0 && !sending && (
          <div className="query-welcome">
            <span className="welcome-orbit">
              <Bot size={25} />
            </span>
            <span className="eyebrow">{mode === 'ask' ? '从自己的积累里找' : '用方法看实际工作'}</span>
            <h3>{initialCopy.title}</h3>
            <p>{initialCopy.text}</p>
            {mode === 'ask' && (
              <div className="suggestion-list">
                {suggestions.map((suggestion) => (
                  <button
                    type="button"
                    key={suggestion}
                    onClick={() => setAskDraft(suggestion)}
                  >
                    {suggestion}
                    <ChevronRight size={14} />
                  </button>
                ))}
              </div>
            )}
            {mode === 'check' && (
              <div className="check-demo-tip">
                <FileText size={17} />
                <p>
                  适合贴 PRD、方案或流程草稿。文字越完整，越能判断哪些处理只是没写出来。
                </p>
              </div>
            )}
          </div>
        )}

        <div className="query-messages">
          {messages.map((message) => {
            if (message.role === 'user') {
              if (mode === 'check') {
                return (
                  <details className="draft-message" key={message.id}>
                    <summary>
                      <span>你提交的草稿</span>
                      <small>{message.content.length} 字 · {formatDateTime(message.createdAt)}</small>
                    </summary>
                    <pre>{message.content}</pre>
                  </details>
                )
              }
              return (
                <div className="query-user-message" key={message.id}>
                  <span className="message-avatar user">
                    <User size={14} />
                  </span>
                  <p>{message.content}</p>
                </div>
              )
            }
            const metadata = message.metadata
            const sources = metadata.sources || []
            const mustChecks = metadata.mustChecks || []
            return (
              <article
                className={cn('query-answer', metadata.found === false && 'is-not-found')}
                key={message.id}
                data-testid={`query-answer-${metadata.kind || 'answer'}`}
              >
                <div className="answer-head">
                  <span className="message-avatar ai">
                    <Bot size={14} />
                  </span>
                  <div>
                    <strong>
                      {metadata.found === false
                        ? '库里还没有记录'
                        : mode === 'ask'
                          ? '来自你批准的方法'
                          : '对照你的方法检查结果'}
                    </strong>
                    <small>{formatDateTime(message.createdAt)}</small>
                  </div>
                </div>
                <div className="answer-text">{message.content}</div>
                {metadata.model && (
                  <div className="response-model">
                    {metadata.model}
                    {typeof metadata.latencyMs === 'number' && metadata.latencyMs > 0
                      ? ` · ${(metadata.latencyMs / 1000).toFixed(1)} 秒`
                      : ''}
                  </div>
                )}

                {metadata.kind === 'lookup' && mustChecks.length > 0 && (
                  <section className="must-check-panel">
                    <header>
                      <ListChecks size={17} />
                      <strong>这次别漏掉的必查项</strong>
                    </header>
                    <ul>
                      {mustChecks.map((item, index) => (
                        <li key={`${item.sourceId}-${index}`}>
                          <span>
                            <Check size={14} />
                          </span>
                          <p>{item.text}</p>
                          <button type="button" onClick={() => onFocusNode(item.sourceId)}>
                            看原文
                          </button>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}

                {metadata.kind === 'check' && metadata.found !== false && (
                  <div className="finding-wrap">
                    <FindingList
                      title="已经覆盖"
                      tone="covered"
                      items={metadata.covered || []}
                      sources={sources}
                      onFocusNode={onFocusNode}
                    />
                    <FindingList
                      title="具体缺少"
                      tone="missing"
                      items={metadata.missing || []}
                      sources={sources}
                      onFocusNode={onFocusNode}
                    />
                    <FindingList
                      title="信息不足"
                      tone="unclear"
                      items={metadata.unclear || []}
                      sources={sources}
                      onFocusNode={onFocusNode}
                    />
                    {(metadata.extraSuggestions || []).length > 0 && (
                      <section className="extra-suggestions">
                        <header>
                          <Lightbulb size={16} /> 方法库之外的补充建议
                        </header>
                        {(metadata.extraSuggestions || []).map((item, index) => (
                          <p key={index}>{item}</p>
                        ))}
                      </section>
                    )}
                  </div>
                )}

                {sources.length > 0 && (
                  <section className="sources-block">
                    <header>
                      <span>资料来源</span>
                      <small>点击定位到地图原文</small>
                    </header>
                    <div className="source-list">
                      {sources.map((source) => (
                        <SourceCard
                          key={source.id}
                          source={source}
                          onFocusNode={onFocusNode}
                          compact
                        />
                      ))}
                    </div>
                  </section>
                )}

                {metadata.found === false && (
                  <div className="not-found-action">
                    <div>
                      <strong>没有记录时，我不会猜。</strong>
                      <p>你可以把这次的想法整理成新方法；批准后，它才会出现在以后的检索里。</p>
                    </div>
                    <button
                      type="button"
                      className="button button-primary button-small"
                      onClick={onCreateMethod}
                    >
                      去创建这个方法
                    </button>
                  </div>
                )}
              </article>
            )
          })}

          {sending && (
            <div className="query-thinking" role="status">
              <span>
                <LoaderCircle size={18} className="spin" />
              </span>
              <div>
                <strong>
                  {mode === 'ask' ? '正在已批准的方法里查找…' : '正在逐项对照你的必查项…'}
                </strong>
                <p>草稿和待审批内容不会进入检索结果。</p>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="query-composer">
        {error && (
          <div className="inline-error" role="alert">
            <AlertCircle size={15} />
            {error}
          </div>
        )}
        <div className={cn('composer-box', mode === 'check' && 'is-tall')}>
          {mode === 'ask' ? (
            <textarea
              value={askDraft}
              rows={2}
              onChange={(event) => setAskDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  submit()
                }
              }}
              placeholder="例如：产品需求文档怎么写？"
              aria-label="输入问题"
              data-testid="query-input"
            />
          ) : (
            <textarea
              value={checkDraft}
              rows={5}
              onChange={(event) => setCheckDraft(event.target.value)}
              placeholder="把正在写的 PRD 或方案草稿贴在这里…"
              aria-label="输入要检查的草稿"
              data-testid="check-input"
            />
          )}
          <button
            type="button"
            className="send-button"
            onClick={submit}
            disabled={!currentDraft.trim() || sending}
            aria-label={mode === 'ask' ? '提问' : '检查草稿'}
            data-testid="query-submit"
          >
            {sending ? <LoaderCircle size={18} className="spin" /> : <ArrowUp size={18} />}
          </button>
        </div>
        <small className="composer-hint">
          {mode === 'ask'
            ? 'Enter 发送 · Shift + Enter 换行'
            : '这里只做对照分析，不会改动你的方法论'}
        </small>
      </div>
    </aside>
  )
}
