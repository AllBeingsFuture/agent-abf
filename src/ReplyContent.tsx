import { createContext, useContext, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { replyTarget } from '../desktop/replyLinks'

const OpenLink = createContext<((href: string) => void) | null>(null)

function Link({ href, children }: { href?: string; children: ReactNode }) {
  const open = useContext(OpenLink)
  if (!href || !open) return <span>{children}</span>
  return <a className="replyLink" href={href} title={href} onClick={event => {
    event.preventDefault()
    open(href)
  }}>
    <OpenLink value={null}>{children}</OpenLink>
  </a>
}

export default function ReplyContent({ text, openLink }: { text: string; openLink: (href: string) => void }) {
  return <OpenLink value={openLink}>
    <Markdown remarkPlugins={[remarkGfm]} urlTransform={url => replyTarget(url) ? url : ''} components={{
      // Let the user open an image explicitly, without fetching remote content.
      img: ({ src, alt }) => <Link href={typeof src === 'string' ? src : undefined}>{alt || '查看图片'}</Link>,
      a: ({ href, children }) => <Link href={href}>{children}</Link>,
    }}>{text}</Markdown>
  </OpenLink>
}
