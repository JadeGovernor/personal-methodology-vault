import {
  BookOpenText,
  ClipboardCheck,
  History,
  Network,
  MonitorDown,
  Settings2,
  SquarePen,
} from 'lucide-react'
import type { Health, View } from '../types'
import { cn } from '../utils'

type Props = {
  view: View
  onNavigate: (view: View) => void
  health: Health | null
  pendingCount: number
  onOpenSettings: () => void
  canInstall: boolean
  onInstall: () => void
}

const navItems: Array<{
  id: View
  label: string
  icon: typeof Network
}> = [
  { id: 'knowledge', label: '知识地图', icon: Network },
  { id: 'create', label: '方法论创建', icon: SquarePen },
  { id: 'history', label: '记录', icon: History },
  { id: 'approvals', label: '审批记录', icon: ClipboardCheck },
]

export function Header({
  view,
  onNavigate,
  health,
  pendingCount,
  onOpenSettings,
  canInstall,
  onInstall,
}: Props) {
  const ai = health?.ai
  return (
    <header className="app-header">
      <button
        type="button"
        className="brand"
        onClick={() => onNavigate('knowledge')}
        aria-label="回到知识地图"
      >
        <span className="brand-mark" aria-hidden="true">
          <BookOpenText size={21} strokeWidth={2.2} />
        </span>
        <span className="brand-copy">
          <strong>个人方法论库</strong>
          <small>想明白的事，随时找回来</small>
        </span>
      </button>

      <nav className="main-nav" aria-label="主导航">
        {navItems.map((item) => {
          const Icon = item.icon
          return (
            <button
              type="button"
              key={item.id}
              data-testid={`nav-${item.id}`}
              className={cn('nav-item', view === item.id && 'is-active')}
              onClick={() => onNavigate(item.id)}
              aria-current={view === item.id ? 'page' : undefined}
            >
              <Icon size={17} />
              <span>{item.label}</span>
              {item.id === 'create' && pendingCount > 0 && (
                <span className="nav-count">{pendingCount}</span>
              )}
            </button>
          )
        })}
      </nav>

      <div className="header-actions">
        {canInstall && (
          <button type="button" className="install-chip" onClick={onInstall}>
            <MonitorDown size={15} />
            安装到程序坞
          </button>
        )}
        <button
          type="button"
          className={cn(
            'model-chip',
            (ai?.mode === 'demo' || ai?.mode === 'unconfigured') && 'is-demo',
          )}
          onClick={onOpenSettings}
          title="查看模型与本地数据配置"
        >
          <span className="model-dot" />
          <span>{ai?.label || '正在检查模型…'}</span>
          <Settings2 size={14} />
        </button>
      </div>
    </header>
  )
}
