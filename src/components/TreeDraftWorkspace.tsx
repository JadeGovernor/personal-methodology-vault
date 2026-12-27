import { useEffect, useState } from 'react'
import { CheckCircle2, ChevronRight, LoaderCircle, MessageSquareText, X } from 'lucide-react'
import { api } from '../api'
import type { DraftTreeNode, MethodNode, TreeDraft } from '../types'
import { cn } from '../utils'

type Props = {
  draft: TreeDraft
  methods: MethodNode[]
  selectedNode: DraftTreeNode | null
  onSelectNode: (node: DraftTreeNode | null) => void
  onChanged: (draft: TreeDraft, methods?: MethodNode[]) => void
  onClose: () => void
}

export function TreeDraftWorkspace({
  draft,
  methods,
  selectedNode,
  onSelectNode,
  onChanged,
  onClose,
}: Props) {
  const [structureFeedback, setStructureFeedback] = useState('')
  const [nodeFeedback, setNodeFeedback] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const methodNodes = draft.nodes.filter((node) => node.kind === 'method')
  const approvedCount = methodNodes.filter((node) => node.content?.status === 'approved').length

  useEffect(() => {
    setNodeFeedback('')
    setError('')
  }, [selectedNode?.id])

  const run = async (key: string, path: string, body: Record<string, unknown> = {}) => {
    setBusy(key)
    setError('')
    try {
      const result = await api<{ draft: TreeDraft; methods?: MethodNode[] }>(
        `/api/drafts/${draft.id}/${path}`,
        { method: 'POST', body: JSON.stringify(body) },
      )
      onChanged(result.draft, result.methods)
      if (key === 'structure-revise') setStructureFeedback('')
      if (key === 'node-revise') setNodeFeedback('')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '处理失败')
    } finally {
      setBusy('')
    }
  }

  const parentLabel = (node: DraftTreeNode) => {
    if (node.parentRef) {
      return draft.nodes.find((item) => item.id === node.parentRef)?.title || '新分支'
    }
    if (node.formalParentId) {
      return methods.find((item) => item.id === node.formalParentId)?.title || '现有方法'
    }
    return '顶层'
  }

  return (
    <>
      <aside className="draft-workspace">
        <header>
          <div>
            <span>{draft.status === 'structure_pending' ? '第 1 步' : '第 2 步'}</span>
            <h2>
              {draft.status === 'structure_pending'
                ? '确认结构'
                : draft.status === 'content_pending'
                  ? '逐条整理'
                  : '整理完成'}
            </h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="稍后继续">
            <X size={18} />
          </button>
        </header>

        {draft.status === 'structure_pending' && (
          <>
            <p className="draft-panel-help">
              虚线和虚线方块是新增部分。先确认结构；通过后才会填写具体方法论。
            </p>
            <div className="draft-node-summary">
              {draft.nodes.map((node) => (
                <button
                  type="button"
                  key={node.id}
                  onClick={() => onSelectNode(node)}
                >
                  <span>{node.kind === 'branch' ? '分支' : '方法'}</span>
                  <strong>{node.title}</strong>
                  <small>放在：{parentLabel(node)}</small>
                  <ChevronRight size={15} />
                </button>
              ))}
            </div>
            <button
              type="button"
              className="button button-primary draft-wide-button"
              disabled={Boolean(busy)}
              onClick={() => run('structure-approve', 'structure/approve')}
            >
              {busy === 'structure-approve' ? <LoaderCircle size={15} className="spin" /> : <CheckCircle2 size={15} />}
              审批通过，固定结构
            </button>
            <div className="draft-feedback">
              <label>继续修改结构</label>
              <textarea
                rows={3}
                value={structureFeedback}
                onChange={(event) => setStructureFeedback(event.target.value)}
                placeholder="例如：把“自信恢复”移到“心态”下面，并把“焦虑恢复”拆成两个方法"
              />
              <button
                type="button"
                className="button button-secondary draft-wide-button"
                disabled={Boolean(busy) || !structureFeedback.trim()}
                onClick={() =>
                  run('structure-revise', 'structure/revise', {
                    feedback: structureFeedback,
                  })
                }
              >
                <MessageSquareText size={15} /> 按意见调整结构
              </button>
            </div>
          </>
        )}

        {draft.status === 'content_pending' && (
          <>
            <p className="draft-panel-help">
              已通过 {approvedCount} / {methodNodes.length} 条。点击任一虚线方块查看内容并单独审批。
            </p>
            <div className="draft-node-summary">
              {methodNodes.map((node) => (
                <button
                  type="button"
                  key={node.id}
                  className={cn(node.content?.status === 'approved' && 'is-approved')}
                  onClick={() => onSelectNode(node)}
                >
                  <span>{node.content?.status === 'approved' ? '已通过' : '待整理'}</span>
                  <strong>{node.title}</strong>
                  <small>放在：{parentLabel(node)}</small>
                  <ChevronRight size={15} />
                </button>
              ))}
            </div>
          </>
        )}

        {draft.status === 'completed' && (
          <div className="draft-complete">
            <CheckCircle2 size={32} />
            <strong>全部方法已逐条审批</strong>
            <p>正式结构图与方法卡已经更新。</p>
            <button type="button" className="button button-primary" onClick={onClose}>
              返回正式树
            </button>
          </div>
        )}
        {error && <div className="draft-error">{error}</div>}
      </aside>

      {selectedNode && (
        <div className="draft-node-layer" onMouseDown={() => onSelectNode(null)}>
          <section className="draft-node-sheet" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div>
                <span>{selectedNode.kind === 'branch' ? '新增分支' : '方法论节点'}</span>
                <h2>{selectedNode.title}</h2>
              </div>
              <button type="button" className="icon-button" onClick={() => onSelectNode(null)}>
                <X size={19} />
              </button>
            </header>
            <div className="draft-node-scroll">
              <div className="draft-node-meta">
                <span>归属：{parentLabel(selectedNode)}</span>
                <p>{selectedNode.reason}</p>
              </div>
              {selectedNode.kind === 'branch' ? (
                <div className="draft-placeholder">
                  这是分类节点，只负责组织下级方法，不需要单独编写执行步骤。
                </div>
              ) : selectedNode.content ? (
                <article className="execution-card">
                  <section>
                    <span>什么时候使用</span>
                    <p>{selectedNode.content.background}</p>
                  </section>
                  <section>
                    <span>目标结果 Object</span>
                    <p>{selectedNode.content.objective}</p>
                  </section>
                  <section className="execution-steps">
                    <span>思维逻辑与执行步骤</span>
                    {selectedNode.content.steps.map((step, index) => (
                      <div key={step.id}>
                        <b>{String(index + 1).padStart(2, '0')}</b>
                        <p><strong>{step.title}</strong>{step.text}</p>
                      </div>
                    ))}
                  </section>
                  {selectedNode.content.supplements.length > 0 && (
                    <section className="execution-supplements">
                      <span>AI 补充建议</span>
                      {selectedNode.content.supplements.map((item, index) => (
                        <p key={index}>{item}</p>
                      ))}
                    </section>
                  )}
                  <section>
                    <span>Case 验收</span>
                    {selectedNode.content.cases.map((item) => (
                      <p key={item.id}>☐ {item.text}</p>
                    ))}
                  </section>
                </article>
              ) : (
                <div className="draft-placeholder">结构通过后，这里会生成完整方法论。</div>
              )}

              {selectedNode.kind === 'method' &&
                draft.status === 'content_pending' &&
                selectedNode.content?.status !== 'approved' && (
                  <div className="draft-node-actions">
                    <button
                      type="button"
                      className="button button-primary"
                      disabled={Boolean(busy)}
                      onClick={() =>
                        run('node-approve', `nodes/${selectedNode.id}/approve`)
                      }
                    >
                      <CheckCircle2 size={15} /> 审批通过
                    </button>
                    <div className="draft-feedback">
                      <label>修改意见</label>
                      <textarea
                        rows={3}
                        value={nodeFeedback}
                        onChange={(event) => setNodeFeedback(event.target.value)}
                        placeholder="写下哪里不准确、太啰嗦或还需要调整"
                      />
                      <button
                        type="button"
                        className="button button-secondary"
                        disabled={Boolean(busy) || !nodeFeedback.trim()}
                        onClick={() =>
                          run('node-revise', `nodes/${selectedNode.id}/revise`, {
                            feedback: nodeFeedback,
                          })
                        }
                      >
                        <MessageSquareText size={15} /> 按意见修改
                      </button>
                    </div>
                  </div>
                )}
            </div>
          </section>
        </div>
      )}
    </>
  )
}
