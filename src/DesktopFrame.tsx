import { useEffect, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Menu, PanelLeft } from 'lucide-react'
import { isMac, isWindows } from './platform'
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
      if (pending && e.key === 'Alt' && !e.defaultPrevented && !document.querySelector('dialog:modal, :popover-open')) openMenu()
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

// Only the flat action lists share navigation. Model selection has its own keyboard handling.
function menuKey(event: ReactKeyboardEvent) {
  const { target, key } = event
  if (!(target instanceof HTMLButtonElement) || event.defaultPrevented || event.nativeEvent.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  const popup = target.popoverTargetElement ?? target.closest('[popover]')
  if (!popup?.matches('.projectMenu, .actionMenu, #composerTools')) return
  const trigger = target.popoverTargetElement === popup
  const arrows = key === 'ArrowDown' || key === 'ArrowUp'
  if (trigger) {
    const open = popup.matches(':popover-open')
    if (!arrows && (open || (key !== 'Enter' && key !== ' '))) return
    if (!open) target.click()
  } else if (!arrows && key !== 'Home' && key !== 'End') return
  event.preventDefault()
  const items = Array.from(popup.querySelectorAll<HTMLButtonElement>('button:enabled'))
  if (!items.length) return
  if (trigger || !arrows) items.at(key === 'ArrowUp' || key === 'End' ? -1 : 0)?.focus()
  else items.at((items.indexOf(target) + (key === 'ArrowDown' ? 1 : -1)) % items.length)?.focus()
}

export function DesktopFrame({ children, modal, toggle, collapsed }: {
  children: ReactNode; modal?: boolean; toggle?: () => void; collapsed?: boolean
}) {
  const label = collapsed ? '展开侧栏' : '收起侧栏'
  const sidebarToggle = !modal && toggle && <button className="sidebarToggle" title={label} aria-label={label}
    aria-expanded={!collapsed} onClick={toggle}><PanelLeft size={isMac ? 17 : 16} /></button>
  if (isMac) return <>{children}{sidebarToggle}</>
  if (!isWindows) return children
  return <div className="desktopApp">
    <div className="desktopTitlebar drag" role="banner" aria-label="应用标题栏">
      <div className="desktopBrand">
        <img src="./abf.png" width="24" height="24" alt="" draggable={false} />abf
        {!modal && <WindowsMenu />}
        {sidebarToggle}
      </div>
    </div>
    <div className="desktopContent" onKeyDown={menuKey}>{children}</div>
  </div>
}
