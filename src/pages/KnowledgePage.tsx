import { useEffect, useState } from 'react'
import { FileSearch, Network, Search, StickyNote, X } from 'lucide-react'
import type { MethodNode } from '../types'
import type { DraftTreeNode, TreeDraft } from '../types'
import { api } from '../api'
import { MethodGraph } from '../components/MethodGraph'
import { MethodDetail } from '../components/MethodDetail'
import { QueryPanel } from '../components/QueryPanel'
import { TreeDraftWorkspace } from '../components/TreeDraftWorkspace'

type Props = {
  methods: MethodNode[]
  selectedId: string | null
  onSelect: (id: string | null) => void
  onCreateMethod: () => void
  onConversationChanged: () => void
  activeDraftId: string | null
  onCloseDraft: () => void
  onDraftChanged: () => void
}

type QueryMode = 'ask' | 'check'
type ViewMode = 'graph' | 'document'

export function KnowledgePage({
  methods,
  selectedId,
  onSelect,
  onCreateMethod,
  onConversationChanged,
  activeDraftId,
  onCloseDraft,
  onDraftChanged,
}: Props) {
  const [queryMode, setQueryMode] = useState<QueryMode | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>(selectedId ? 'document' : 'graph')
  const [draft, setDraft] = useState<TreeDraft | null>(null)
  const [selectedDraftNode, setSelectedDraftNode] = useState<DraftTreeNode | null>(null)

  useEffect(() => {
    if (!activeDraftId) {
      setDraft(null)
      setSelectedDraftNode(null)
      return
    }
    setViewMode('graph')
    api<{ draft: TreeDraft }>(`/api/drafts/${activeDraftId}`)
      .then((result) => setDraft(result.draft))
      .catch(() => setDraft(null))
  }, [activeDraftId])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setQueryMode('ask')
      }
      if (event.key === 'Escape' && queryMode) setQueryMode(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [queryMode])

  const openMethod = (id: string) => {
    onSelect(id)
    setViewMode('document')
    setQueryMode(null)
  }

  return (
    <main className={`knowledge-layout is-${viewMode}`}>
      <div className="view-switch" role="tablist" aria-label="知识视图">
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'graph'}
          className={viewMode === 'graph' ? 'is-active' : ''}
          onClick={() => setViewMode('graph')}
          data-testid="view-graph"
        >
          <Network size={15} /> 树图
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewMode === 'document'}
          className={viewMode === 'document' ? 'is-active' : ''}
          onClick={() => setViewMode('document')}
          data-testid="view-document"
        >
          <StickyNote size={15} /> 文档
        </button>
      </div>

      {viewMode === 'graph' ? (
        <MethodGraph
          methods={methods}
          selectedId={selectedId}
          onOpen={openMethod}
          onCreate={onCreateMethod}
          draft={draft}
          onDraftOpen={(node) => {
            setSelectedDraftNode(node)
          }}
        />
      ) : (
        <MethodDetail
          methods={methods}
          selectedId={selectedId}
          onSelect={onSelect}
          onCreate={onCreateMethod}
        />
      )}

      {!draft && <div className="knowledge-command" role="group" aria-label="方法助手">
        <button
          type="button"
          className="command-primary"
          onClick={() => setQueryMode('ask')}
          data-testid="open-query-sheet"
        >
          <Search size={17} />
          <span>问问自己的方法</span>
          <kbd>⌘ K</kbd>
        </button>
        <span className="command-divider" />
        <button
          type="button"
          className="command-secondary"
          onClick={() => setQueryMode('check')}
          data-testid="open-check-sheet"
        >
          <FileSearch size={16} />
          检查草稿
        </button>
      </div>}

      {draft && (
        <TreeDraftWorkspace
          draft={draft}
          methods={methods}
          selectedNode={selectedDraftNode}
          onSelectNode={setSelectedDraftNode}
          onChanged={(nextDraft) => {
            setDraft(nextDraft)
            if (selectedDraftNode) {
              setSelectedDraftNode(
                nextDraft.nodes.find((node) => node.id === selectedDraftNode.id) || null,
              )
            }
            onDraftChanged()
          }}
          onClose={() => {
            setDraft(null)
            setSelectedDraftNode(null)
            onCloseDraft()
          }}
        />
      )}

      {queryMode && (
        <div
          className="query-sheet-layer"
          role="presentation"
          onMouseDown={() => setQueryMode(null)}
        >
          <section
            className="query-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={queryMode === 'ask' ? '问问自己的方法' : '检查草稿'}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <QueryPanel
              initialMode={queryMode}
              onClose={() => setQueryMode(null)}
              onFocusNode={openMethod}
              onCreateMethod={() => {
                setQueryMode(null)
                onCreateMethod()
              }}
              onConversationChanged={onConversationChanged}
            />
          </section>
        </div>
      )}
    </main>
  )
}
