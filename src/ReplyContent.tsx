import { createContext, useContext, type ReactNode } from 'react'
import Markdown from 'react-markdown'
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

export default function ReplyContent({ text, openLink }: { text: string; openLink: (href: string) => void }) {
  return <OpenLink value={openLink}>
    <Markdown remarkPlugins={[remarkGfm]} urlTransform={url => replyTarget(url) ? url : ''} components={{
      // Let the user open an image explicitly, without fetching remote content.
      img: ({ src, alt }) => <Link image href={typeof src === 'string' ? src : undefined}>{alt || '查看图片'}</Link>,
      a: ({ href, children }) => <Link href={href}>{children}</Link>,
    }}>{text}</Markdown>
  </OpenLink>
}
