import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import Markdown, { type Components, type ExtraProps } from 'react-markdown'
import { Check, Copy } from 'lucide-react'
import { isWindows } from './platform'
import remarkGfm from 'remark-gfm'
import { mediaKind, replyFileAction, replyTarget } from '../desktop/replyLinks'

const OpenLink = createContext<((href: string) => void) | null>(null)

function Link({ href, children, image }: { href?: string; children: ReactNode; image?: boolean }) {
  const open = useContext(OpenLink)
  const target = replyTarget(href)
  if (!href || !open || !target) return <span>{children}</span>
  const action = target.path !== undefined ? replyFileAction(target.path) : mediaKind(new URL(target.url).pathname)
  const media = action === 'image' || action === 'video' || (image && action !== 'run')
  // Show the actual name even if a Markdown label disguises a script or application.
  const executable = action === 'run' && target.path?.split('/').at(-1)
  return <a className={media ? 'replyLink mediaLink' : 'replyLink'} href={href} title={executable ? target.path : href} onClick={event => {
    event.preventDefault()
    open(href)
  }}>
    <OpenLink value={null}>{executable ? <>运行 <bdi>{executable}</bdi></> : children}</OpenLink>
  </a>
}

function CodeBlock({ children, node }: ExtraProps & { children?: ReactNode }) {
  const block = useRef<HTMLPreElement>(null)
  const [status, setStatus] = useState('复制代码')
  useEffect(() => {
    if (status === '复制代码') return
    const timer = window.setTimeout(() => setStatus('复制代码'), 1800)
    return () => window.clearTimeout(timer)
  }, [status])
  const code = node?.children[0]
  const classes = code?.type === 'element' && code.properties.className
  const language = Array.isArray(classes) && classes.find(name => String(name).startsWith('language-'))
  async function copy() {
    try {
      await navigator.clipboard.writeText(block.current!.textContent ?? '')
      setStatus('已复制')
    } catch { setStatus('请手动复制') }
  }
  return <div className="replyCode">
    <div className="codeBar">
      <span>{language && String(language).slice(9)}</span>
      <button onClick={copy} aria-label={status} title={status}>
        {status === '已复制' ? <Check size={14}/> : <Copy size={14}/>}
        {status === '请手动复制' && status}
      </button>
    </div>
    <pre ref={block}>{children}</pre>
  </div>
}

const readingBlocks: Components = isWindows ? {
  pre: CodeBlock,
  table: ({ children }) => <div className="replyTable"><table>{children}</table></div>,
} : {}

export default function ReplyContent({ text, openLink }: { text: string; openLink: (href: string) => void }) {
  return <OpenLink value={openLink}>
    <Markdown remarkPlugins={[remarkGfm]} urlTransform={url => replyTarget(url) ? url : ''} components={{
      ...readingBlocks,
      // Let the user open an image explicitly, without fetching remote content.
      img: ({ src, alt }) => <Link image href={typeof src === 'string' ? src : undefined}>{alt || '查看图片'}</Link>,
      a: ({ href, children }) => <Link href={href}>{children}</Link>,
    }}>{text}</Markdown>
  </OpenLink>
}
