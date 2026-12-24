import type { ReactNode } from 'react'
import { isWindows } from './platform'
import './desktop.css'

document.documentElement.dataset.platform = window.relay.platform

export function DesktopFrame({ children }: { children: ReactNode }) {
  if (!isWindows) return children
  return <div className="desktopApp">
    <div className="desktopTitlebar drag" role="banner" aria-label="应用标题栏">
      <img src="./abf.png" width="18" height="18" alt="" draggable={false} />
      <span>abf</span>
    </div>
    <div className="desktopContent">{children}</div>
  </div>
}
