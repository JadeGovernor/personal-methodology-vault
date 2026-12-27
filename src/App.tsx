import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { api } from './api'
import type { Health, MethodNode, View } from './types'
import { Header } from './components/Header'
import { SettingsDialog } from './components/SettingsDialog'
import { KnowledgePage } from './pages/KnowledgePage'
import { CreatePage } from './pages/CreatePage'
import { HistoryPage } from './pages/HistoryPage'
import { ApprovalLogPage } from './pages/ApprovalLogPage'
import { cn } from './utils'

type Toast = {
  id: number
  message: string
  tone: 'success' | 'error' | 'info'
}

function viewFromHash(): View {
  const value = window.location.hash.replace(/^#\/?/, '')
  if (['knowledge', 'create', 'history', 'approvals'].includes(value)) {
    return value as View
  }
  return 'knowledge'
}

export default function App() {
  const [view, setView] = useState<View>(viewFromHash)
  const [health, setHealth] = useState<Health | null>(null)
  const [methods, setMethods] = useState<MethodNode[]>([])
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [toast, setToast] = useState<Toast | null>(null)
  const [bootError, setBootError] = useState('')
  const [installPrompt, setInstallPrompt] = useState<
    (Event & { prompt: () => Promise<void>; userChoice: Promise<unknown> }) | null
  >(null)

  const navigate = useCallback((next: View) => {
    setView(next)
    window.location.hash = `/${next}`
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const refreshData = useCallback(async () => {
    try {
      const [healthResult, methodResult] = await Promise.all([
        api<Health>('/api/health'),
        api<{ methods: MethodNode[] }>('/api/methods'),
      ])
      setHealth(healthResult)
      setMethods(methodResult.methods)
      setBootError('')
      setSelectedNodeId((current) =>
        current && methodResult.methods.some((node) => node.id === current) ? current : null,
      )
    } catch (error) {
      setBootError(error instanceof Error ? error.message : '无法连接本地服务')
    }
  }, [])

  useEffect(() => {
    refreshData()
  }, [refreshData])

  useEffect(() => {
    const onSync = () => void refreshData()
    window.addEventListener('method-vault-sync', onSync)
    return () => window.removeEventListener('method-vault-sync', onSync)
  }, [refreshData])

  useEffect(() => {
    const onHashChange = () => setView(viewFromHash())
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  useEffect(() => {
    const onBeforeInstall = (event: Event) => {
      event.preventDefault()
      setInstallPrompt(
        event as Event & {
          prompt: () => Promise<void>
          userChoice: Promise<unknown>
        },
      )
    }
    window.addEventListener('beforeinstallprompt', onBeforeInstall)
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const notify = useCallback(
    (message: string, tone: 'success' | 'error' | 'info' = 'success') => {
      setToast({ id: Date.now(), message, tone })
    },
    [],
  )

  const focusNode = useCallback(
    (id: string) => {
      setSelectedNodeId(id)
      navigate('knowledge')
      window.setTimeout(() => {
        document.querySelector('.method-detail')?.scrollIntoView({
          block: 'nearest',
          behavior: 'smooth',
        })
      }, 60)
    },
    [navigate],
  )

  const runChanged = useCallback(() => {
    refreshData()
  }, [refreshData])

  return (
    <div className="app-shell">
      <Header
        view={view}
        onNavigate={navigate}
        health={health}
        pendingCount={health?.stats.pending || 0}
        onOpenSettings={() => setSettingsOpen(true)}
        canInstall={Boolean(installPrompt)}
        onInstall={() => {
          if (!installPrompt) return
          void installPrompt.prompt().then(() => setInstallPrompt(null))
        }}
      />

      {bootError && (
        <div className="boot-error">
          <AlertCircle size={18} />
          <span>
            <strong>连接本地服务失败：</strong>
            {bootError}。请确认已在本机启动项目。
          </span>
          <button type="button" onClick={refreshData}>重试</button>
        </div>
      )}

      <div className="app-body">
        {view === 'knowledge' && (
          <KnowledgePage
            methods={methods}
            selectedId={selectedNodeId}
            onSelect={setSelectedNodeId}
            onCreateMethod={() => navigate('create')}
            onConversationChanged={runChanged}
            activeDraftId={activeDraftId}
            onCloseDraft={() => setActiveDraftId(null)}
            onDraftChanged={runChanged}
          />
        )}
        {view === 'create' && (
          <CreatePage
            methods={methods}
            onDataChanged={runChanged}
            onNotify={notify}
            onOpenDraft={(draftId) => {
              setActiveDraftId(draftId)
              navigate('knowledge')
            }}
          />
        )}
        {view === 'history' && <HistoryPage onFocusNode={focusNode} />}
        {view === 'approvals' && (
          <ApprovalLogPage onOpenHistory={() => navigate('history')} />
        )}
      </div>

      <SettingsDialog
        open={settingsOpen}
        health={health}
        onClose={() => setSettingsOpen(false)}
        onRefresh={refreshData}
      />

      {toast && (
        <div className={cn('toast', `toast-${toast.tone}`)} role="status">
          <span>
            {toast.tone === 'success' ? (
              <CheckCircle2 size={19} />
            ) : toast.tone === 'error' ? (
              <AlertCircle size={19} />
            ) : (
              <Info size={19} />
            )}
          </span>
          <p>{toast.message}</p>
          <button type="button" onClick={() => setToast(null)} aria-label="关闭提示">
            <X size={16} />
          </button>
        </div>
      )}
    </div>
  )
}
