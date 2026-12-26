import { useEffect, useState } from 'react'
import { FileSearch, Search } from 'lucide-react'
import type { MethodNode } from '../types'
import { MethodTree } from '../components/MethodTree'
import { MethodDetail } from '../components/MethodDetail'
import { QueryPanel } from '../components/QueryPanel'

type Props = {
  methods: MethodNode[]
  selectedId: string | null
  onSelect: (id: string | null) => void
  onCreateMethod: () => void
  onConversationChanged: () => void
}

type QueryMode = 'ask' | 'check'

export function KnowledgePage({
  methods,
  selectedId,
  onSelect,
  onCreateMethod,
  onConversationChanged,
}: Props) {
  const [queryMode, setQueryMode] = useState<QueryMode | null>(null)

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

  return (
    <main className="knowledge-layout">
      <MethodTree
        methods={methods}
        selectedId={selectedId}
        onSelect={(id) => onSelect(id)}
        onCreate={onCreateMethod}
      />
      <MethodDetail
        methods={methods}
        selectedId={selectedId}
        onSelect={(id) => onSelect(id)}
        onCreate={onCreateMethod}
      />

      <div className="knowledge-command" role="group" aria-label="方法助手">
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
      </div>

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
              onFocusNode={(id) => {
                onSelect(id)
                setQueryMode(null)
              }}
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
