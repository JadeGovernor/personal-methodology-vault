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

export function KnowledgePage({
  methods,
  selectedId,
  onSelect,
  onCreateMethod,
  onConversationChanged,
}: Props) {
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
      <QueryPanel
        onFocusNode={(id) => onSelect(id)}
        onCreateMethod={onCreateMethod}
        onConversationChanged={onConversationChanged}
      />
    </main>
  )
}
