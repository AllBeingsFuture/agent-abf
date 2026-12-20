import { createContext, useContext, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { mediaKind, replyTarget } from '../desktop/replyLinks'

const OpenLink = createContext<((href: string) => void) | null>(null)

function Link({ href, children, image }: { href?: string; children: ReactNode; image?: boolean }) {
  const open = useContext(OpenLink)
  if (!href || !open) return <span>{children}</span>
  const target = replyTarget(href)
  const media = image || (target && mediaKind(target.path ?? new URL(target.url).pathname))
  return <a className={media ? 'replyLink mediaLink' : 'replyLink'} href={href} title={href} onClick={event => {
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
      img: ({ src, alt }) => <Link image href={typeof src === 'string' ? src : undefined}>{alt || '查看图片'}</Link>,
      a: ({ href, children }) => <Link href={href}>{children}</Link>,
    }}>{text}</Markdown>
  </OpenLink>
}
