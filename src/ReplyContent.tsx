import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

export default function ReplyContent({ text }: { text: string }) {
  return <Markdown remarkPlugins={[remarkGfm]} components={{
    img: () => null,
    a: ({ children }) => <span>{children}</span>,
  }}>{text}</Markdown>
}
