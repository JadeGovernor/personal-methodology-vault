import { useEffect, useMemo, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  Crown,
  GripVertical,
  ListPlus,
  LoaderCircle,
  MapPin,
  Plus,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react'
import type {
  Entry,
  MethodNode,
  NodeSnapshot,
  Proposal,
} from '../types'
import {
  actionMeta,
  cn,
  descendants,
  entryId,
  flattenTree,
  pathLabel,
} from '../utils'
import { ProposalDiff } from './ProposalDiff'

type DraftPatch = {
  title: string
  rationale: string
  after: NodeSnapshot
}

type Props = {
  proposal: Proposal | null
  methods: MethodNode[]
  onClose: () => void
  onSave: (id: string, draft: DraftPatch) => Promise<boolean>
  onApprove: (id: string, draft: DraftPatch) => Promise<boolean>
  onReject: (id: string, feedback: string) => Promise<boolean>
}

function cloneAfter(after: NodeSnapshot): NodeSnapshot {
  return structuredClone(after)
}

function EntryEditor({
  label,
  hint,
  items,
  onChange,
  placeholder,
  kind = 'plain',
}: {
  label: string
  hint: string
  items: Entry[]
  onChange: (items: Entry[]) => void
  placeholder: string
  kind?: 'plain' | 'check' | 'step'
}) {
  const update = (id: string, patch: Partial<Entry>) => {
    onChange(items.map((item) => (item.id === id ? { ...item, ...patch } : item)))
  }
  const move = (index: number, direction: -1 | 1) => {
    const nextIndex = index + direction
    if (nextIndex < 0 || nextIndex >= items.length) return
    const next = [...items]
    ;[next[index], next[nextIndex]] = [next[nextIndex], next[index]]
    onChange(next)
  }
  return (
    <section className="editor-section">
      <header>
        <div>
          <h3>{label}</h3>
          <p>{hint}</p>
        </div>
        <span>{items.length}</span>
      </header>
      <div className="entry-editor-list">
        {items.map((item, index) => (
          <div
            className={cn('entry-editor-row', kind === 'check' && item.required && 'is-required')}
            key={item.id}
          >
            {kind === 'step' ? (
              <span className="editor-index">{index + 1}</span>
            ) : (
              <span className="editor-grip">
                <GripVertical size={15} />
              </span>
            )}
            <textarea
              rows={kind === 'step' ? 2 : 1}
              value={item.text}
              onChange={(event) => update(item.id, { text: event.target.value })}
              placeholder={placeholder}
            />
            {kind === 'check' && (
              <label className="required-toggle" title="标记为必查">
                <input
                  type="checkbox"
                  checked={item.required !== false}
                  onChange={(event) => update(item.id, { required: event.target.checked })}
                />
                <span>
                  <ShieldCheck size={14} /> 必查
                </span>
              </label>
            )}
            <div className="entry-actions">
              <button
                type="button"
                onClick={() => move(index, -1)}
                disabled={index === 0}
                aria-label="上移"
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                onClick={() => move(index, 1)}
                disabled={index === items.length - 1}
                aria-label="下移"
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                onClick={() => onChange(items.filter((entry) => entry.id !== item.id))}
                aria-label="删除这一项"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="add-entry-button"
        onClick={() =>
          onChange([
            ...items,
            {
              id: entryId(kind === 'check' ? 'check' : kind === 'step' ? 'step' : 'item'),
              text: '',
              ...(kind === 'check' ? { required: true } : {}),
            },
          ])
        }
      >
        <Plus size={15} /> 添加{kind === 'step' ? '一步' : kind === 'check' ? '检查项' : '一条'}
      </button>
    </section>
  )
}

export function ProposalDrawer({
  proposal,
  methods,
  onClose,
  onSave,
  onApprove,
  onReject,
}: Props) {
  const [title, setTitle] = useState('')
  const [rationale, setRationale] = useState('')
  const [after, setAfter] = useState<NodeSnapshot | null>(null)
  const [draftId, setDraftId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState<'save' | 'approve' | 'reject' | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!proposal) return
    setTitle(proposal.title)
    setRationale(proposal.rationale)
    setAfter(cloneAfter(proposal.after))
    setDraftId(proposal.id)
    setFeedback('')
    setError('')
    setBusy(null)
  }, [proposal?.id, proposal?.updatedAt])

  useEffect(() => {
    if (!proposal) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [proposal, busy, onClose])

  const options = useMemo(() => flattenTree(methods), [methods])
  if (!proposal || !after || draftId !== proposal.id) return null
  const meta = actionMeta[proposal.action]
  const editableContent =
    proposal.action === 'create' || proposal.action === 'update'
  const destinationId = after.parent_id
  const excluded = proposal.targetNodeId
    ? new Set([proposal.targetNodeId, ...descendants(methods, proposal.targetNodeId)])
    : new Set<string>()
  const isDirty =
    title !== proposal.title ||
    rationale !== proposal.rationale ||
    JSON.stringify(after) !== JSON.stringify(proposal.after)
  const dependencyBlocked = proposal.dependencies?.some(
    (dependency) => dependency.status !== 'approved',
  )
  const destinationLabel = !destinationId
    ? '顶层'
    : destinationId.startsWith('@proposal:')
      ? `新建分支「${proposal.dependencies?.[0]?.afterTitle || '待批准'}」下`
      : pathLabel(
          options.find(({ node }) => node.id === destinationId)?.node.path || [],
          '所选已有位置',
        )
  const draft: DraftPatch = { title, rationale, after }

  const run = async (kind: 'save' | 'approve' | 'reject') => {
    setBusy(kind)
    setError('')
    try {
      if (kind === 'save') {
        const success = await onSave(proposal.id, draft)
        if (!success) setError('这次修改没有保存成功，请再试一次。')
      } else if (kind === 'approve') {
        const success = await onApprove(proposal.id, draft)
        if (!success) setError('这次没有成功写入，请检查页面提示后重试。')
      } else {
        if (!feedback.trim()) {
          setError('先写下你觉得哪里不合适，AI 会按这段意见继续改。')
          return
        }
        const success = await onReject(proposal.id, feedback.trim())
        if (!success) setError('提案已处理，但 AI 暂时没有成功改出新版。')
      }
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="drawer-layer" role="presentation" onMouseDown={() => !busy && onClose()}>
      <section
        className="proposal-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="proposal-drawer-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="drawer-header">
          <div className="drawer-title-wrap">
            <span className={`action-badge tone-${meta.tone}`}>{meta.label}</span>
            <div>
              <small>待审批提案 · 第 {proposal.revision} 次编辑</small>
              <h2 id="proposal-drawer-title">{proposal.after.title || proposal.title}</h2>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={Boolean(busy)}
            aria-label="关闭提案"
          >
            <X size={20} />
          </button>
        </header>

        <div className="drawer-scroll">
          <div className="drawer-safety-note">
            <span>
              <AlertCircle size={17} />
            </span>
            <p>
              <strong>这里仍不是正式内容。</strong>
              你的修改可以先保存到待审批区；只有点击“批准并写入”，地图和检索才会使用它。
            </p>
          </div>

          {dependencyBlocked && (
            <div className="dependency-warning">
              <ListPlus size={17} />
              <p>
                这条方法会放进一个尚未批准的新分支。请先批准前置提案
                {proposal.dependencies
                  ?.filter((item) => item.status !== 'approved')
                  .map((item) => `「${item.afterTitle || item.title}」`)
                  .join('、')}
                。
              </p>
            </div>
          )}

          <section className="drawer-section">
            <div className="drawer-section-heading">
              <span className="section-step">01</span>
              <div>
                <h3>是什么动作，放在哪里</h3>
                <p>先把归属和改动看清楚。</p>
              </div>
            </div>
            <ProposalDiff
              proposal={proposal}
              afterOverride={after}
              parentOverride={destinationId}
              destinationLabel={destinationLabel}
            />
          </section>

          <section className="drawer-section">
            <div className="drawer-section-heading">
              <span className="section-step">02</span>
              <div>
                <h3>为什么建议这么放</h3>
                <p>理由可以改，最终写入位置由你决定。</p>
              </div>
            </div>
            <label className="form-field">
              <span>提案动作名</span>
              <input value={title} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className="form-field">
              <span>建议理由</span>
              <textarea
                rows={3}
                value={rationale}
                onChange={(event) => setRationale(event.target.value)}
              />
            </label>
          </section>

          {(proposal.action === 'create' ||
            proposal.action === 'update' ||
            proposal.action === 'move') && (
            <section className="drawer-section">
              <div className="drawer-section-heading">
                <span className="section-step">03</span>
                <div>
                  <h3>批准前，按你的读法改到顺手</h3>
                  <p>标题、归属、步骤、必查项和例子都可以在提交前调整。</p>
                </div>
              </div>

              <div className="editor-grid-two">
                <label className="form-field">
                  <span>方法标题</span>
                  <input
                    value={after.title}
                    disabled={proposal.action === 'move'}
                    onChange={(event) =>
                      setAfter({ ...after, title: event.target.value })
                    }
                    data-testid="proposal-title-input"
                  />
                </label>
                <label className="form-field">
                  <span>归属位置</span>
                  <div className="select-wrap">
                    <select
                      value={after.parent_id || ''}
                      onChange={(event) =>
                        setAfter({
                          ...after,
                          parent_id: event.target.value || null,
                        })
                      }
                      data-testid="proposal-parent-select"
                    >
                      <option value="">顶层</option>
                      {after.parent_id?.startsWith('@proposal:') && (
                        <option value={after.parent_id}>
                          待批准的新分支（保持原建议）
                        </option>
                      )}
                      {options.map(({ node, depth }) => (
                        <option
                          key={node.id}
                          value={node.id}
                          disabled={excluded.has(node.id)}
                        >
                          {`${'　'.repeat(depth)}${node.title}`}
                        </option>
                      ))}
                    </select>
                    <ChevronDown size={15} />
                  </div>
                </label>
              </div>

              {editableContent && (
                <>
                  <div className="editor-grid-two textareas">
                    <label className="form-field">
                      <span>什么时候用 <em>可留空</em></span>
                      <textarea
                        rows={3}
                        value={after.content.whenToUse}
                        placeholder="例如：第一次写 PRD、需要别人评审时"
                        onChange={(event) =>
                          setAfter({
                            ...after,
                            content: { ...after.content, whenToUse: event.target.value },
                          })
                        }
                      />
                    </label>
                    <label className="form-field">
                      <span>核心逻辑 <em>可留空</em></span>
                      <textarea
                        rows={3}
                        value={after.content.coreLogic}
                        placeholder="用一两句话概括你最看重的判断方式"
                        onChange={(event) =>
                          setAfter({
                            ...after,
                            content: { ...after.content, coreLogic: event.target.value },
                          })
                        }
                      />
                    </label>
                  </div>

                  <EntryEditor
                    label="思考与行动顺序"
                    hint="先想什么、后做什么；每一步都写成能照着执行的话。"
                    items={after.content.steps}
                    placeholder="例如：先写清这次要解决的业务问题和判断标准"
                    kind="step"
                    onChange={(items) =>
                      setAfter({
                        ...after,
                        content: { ...after.content, steps: items },
                      })
                    }
                  />

                  <EntryEditor
                    label="必查项与检查项"
                    hint="标记为“必查”的内容会在相关回答中单独出现。"
                    items={after.content.checks}
                    placeholder="例如：跳转失败时必须提示用户能否重试"
                    kind="check"
                    onChange={(items) =>
                      setAfter({
                        ...after,
                        content: { ...after.content, checks: items },
                      })
                    }
                  />

                  <EntryEditor
                    label="易错点"
                    hint="把曾经漏过、以后不想再漏的内容留在这里。"
                    items={after.content.pitfalls}
                    placeholder="例如：只写了正常流程，没有写异常与恢复"
                    onChange={(items) =>
                      setAfter({
                        ...after,
                        content: { ...after.content, pitfalls: items },
                      })
                    }
                  />

                  <EntryEditor
                    label="具体例子"
                    hint="可选。用真实场景说明这条方法怎么落地。"
                    items={after.content.examples}
                    placeholder="例如：支付页跳转失败后提示原因，保留重试按钮"
                    onChange={(items) =>
                      setAfter({
                        ...after,
                        content: { ...after.content, examples: items },
                      })
                    }
                  />
                </>
              )}
            </section>
          )}

          <section className="reject-section">
            <div>
              <span className="reject-icon">
                <RotateCcw size={18} />
              </span>
              <div>
                <h3>不合适？直接告诉 AI 哪里有问题</h3>
                <p>
                  这里不是简单点“拒绝”。写下你的意见后，旧提案会进入审批记录，AI
                  会据此生成一版新提案，你可以继续改、继续退回，直到满意再批准。
                </p>
              </div>
            </div>
            <textarea
              rows={3}
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              placeholder="例如：标题改成「PRD 异常与兜底检查」；必须补上“明确能否重试”和“如何恢复”"
              data-testid="reject-feedback"
            />
            <button
              type="button"
              className="button button-reject"
              onClick={() => run('reject')}
              disabled={Boolean(busy) || !feedback.trim()}
              data-testid="reject-submit"
            >
              {busy === 'reject' ? (
                <LoaderCircle size={16} className="spin" />
              ) : (
                <Send size={15} />
              )}
              退回并让 AI 继续修改
            </button>
          </section>

          {error && (
            <div className="drawer-error" role="alert">
              <AlertCircle size={16} /> {error}
            </div>
          )}
        </div>

        <footer className="drawer-footer">
          <div className="drawer-footer-copy">
            {isDirty ? (
              <>
                <span className="dirty-dot" /> 有尚未保存的修改
              </>
            ) : (
              <>
                <CheckCircle2 size={15} /> 已与待审批版本一致
              </>
            )}
          </div>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => run('save')}
            disabled={Boolean(busy)}
            data-testid="proposal-save"
          >
            {busy === 'save' ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
            保存到待审批
          </button>
          <button
            type="button"
            className="button button-primary button-approve"
            onClick={() => run('approve')}
            disabled={Boolean(busy) || Boolean(dependencyBlocked)}
            data-testid="proposal-approve"
          >
            {busy === 'approve' ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <Crown size={16} />
            )}
            批准并写入
          </button>
        </footer>
      </section>
    </div>
  )
}
