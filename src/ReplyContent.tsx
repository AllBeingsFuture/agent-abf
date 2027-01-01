import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import Markdown from 'react-markdown'
import { fileManager, isMac, isWindows } from './platform'
import remarkGfm from 'remark-gfm'
import { mediaKind, replyFileAction, replyTarget } from '../desktop/replyLinks'

export type OpenReplyLink = (href: string, reveal?: boolean) => void
const OpenLink = createContext<OpenReplyLink | null>(null)

function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null)
  const [result, setResult] = useState<'copied' | 'failed'>()
  useEffect(() => {
    if (!result) return
    const timer = window.setTimeout(() => setResult(undefined), 1800)
    return () => window.clearTimeout(timer)
  }, [result])

  async function copy() {
    const text = pre.current?.querySelector('code')?.textContent
    if (!text) return
    try {
      // Markdown adds one trailing newline to nonempty code blocks.
      await navigator.clipboard.writeText(text.replace(/\n$/, ''))
      setResult('copied')
    } catch {
      setResult('failed')
    }
  }

  const label = result === 'copied' ? '已复制代码' : result === 'failed' ? '无法复制，请手动选择文本。' : '复制代码'
  const Icon = result === 'copied' ? Check : result === 'failed' ? CircleAlert : Copy
  return <pre className="replyCode" ref={pre}>
    {children}
    <button type="button" title={label} aria-label={label} data-result={result} onClick={copy}>
      <Icon size={14} />
    </button>
  </pre>
}

function Link({ href, children, image }: { href?: string; children: ReactNode; image?: boolean }) {
  const open = useContext(OpenLink)
  const target = replyTarget(href, isWindows)
  if (!href || !open || !target) return <span>{children}</span>
  const action = target.path !== undefined ? replyFileAction(target.path) : mediaKind(new URL(target.url).pathname)
  const media = action === 'image' || action === 'video' || (image && action !== 'run')
  // Show the actual name even if a Markdown label disguises a script or application.
  const executable = action === 'run' && target.path?.split('/').at(-1)
  const title = target.path ? target.path + '\n' + (isMac ? '⌘' : 'Ctrl') + ' + 点击在' + fileManager + '中显示' : href
  return <a className={media ? 'replyLink mediaLink' : 'replyLink'} href={href} title={title} onClick={event => {
    event.preventDefault()
    open(href, target.path !== undefined && (isMac ? event.metaKey : event.ctrlKey))
  }}>
    <OpenLink value={null}>{executable ? <>运行 <bdi>{executable}</bdi></> : children}</OpenLink>
  </a>
}

export default function ReplyContent({ text, openLink }: { text: string; openLink: OpenReplyLink }) {
  return <OpenLink value={openLink}>
    <Markdown remarkPlugins={[remarkGfm]} urlTransform={url => replyTarget(url, isWindows) ? url : ''} components={{
      pre: CodeBlock,
      table: ({ children }) => <div className="replyTable"><table>{children}</table></div>,
      // Let the user open an image explicitly, without fetching remote content.
      img: ({ src, alt }) => <Link image href={typeof src === 'string' ? src : undefined}>{alt || '查看图片'}</Link>,
      a: ({ href, children }) => <Link href={href}>{children}</Link>,
    }}>{text}</Markdown>
  </OpenLink>
}
