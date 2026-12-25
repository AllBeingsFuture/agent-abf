import { useEffect, type ReactNode } from 'react'
import { Menu, PanelLeft } from 'lucide-react'
import { isWindows } from './platform'
import './windows-controls.css'
import './desktop.css'

document.documentElement.dataset.platform = window.relay.platform

const openMenu = () => void window.relay.call('windowMenu')

function WindowsMenu() {
  useEffect(() => {
    let pending = false
    const cancel = () => { pending = false }
    const down = (e: KeyboardEvent) => {
      if (!e.repeat) pending = e.key === 'Alt' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.isComposing
    }
    const up = (e: KeyboardEvent) => {
      if (pending && e.key === 'Alt' && !e.defaultPrevented && !document.querySelector('dialog:modal')) openMenu()
      cancel()
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', cancel)
    window.addEventListener('pointerdown', cancel, true)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', cancel)
      window.removeEventListener('pointerdown', cancel, true)
    }
  }, [])
  return <button title="应用菜单 (Alt)" aria-label="应用菜单" aria-haspopup="menu" onClick={openMenu}><Menu size={17} /></button>
}

export function DesktopFrame({ children, modal, toggle, collapsed }: {
  children: ReactNode; modal?: boolean; toggle?: () => void; collapsed?: boolean
}) {
  if (!isWindows) return children
  return <div className="desktopApp">
    <div className="desktopTitlebar drag" role="banner" aria-label="应用标题栏">
      <div className="desktopBrand">
        <img src="./abf.png" width="24" height="24" alt="" draggable={false} />abf
        {!modal && <WindowsMenu />}
        {!modal && toggle && <button title={collapsed ? '展开侧栏' : '收起侧栏'} aria-expanded={!collapsed}
          onClick={toggle}><PanelLeft size={16} /></button>}
      </div>
    </div>
    <div className="desktopContent">{children}</div>
  </div>
}
