import { createRequire } from 'node:module'
import { parentPort, workerData } from 'node:worker_threads'
import { unzipSync, strFromU8 } from 'fflate'
import { SaxesParser } from 'saxes'

type RtfNode = { content?: RtfNode[]; value?: string }
function rtf(node: RtfNode, depth = 0): string {
  return node.value ?? node.content?.map(n => rtf(n, depth + 1)).join(depth ? '' : '\n') ?? ''
}

function office(bytes: Uint8Array, ext: string) {
  const match = {
    '.docx': /^word\/(document|footnotes|endnotes|header\d+|footer\d+)\.xml$/,
    '.pptx': /^ppt\/(slides\/slide|notesSlides\/notesSlide)\d+\.xml$/,
    '.xlsx': /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
    '.epub': /\.x?html?$/i,
  }[ext]!
  let remaining = 64 * 1024 * 1024
  const parts = unzipSync(bytes, {
    filter: file => {
      if (!match.test(file.name)) return false
      remaining -= file.originalSize
      if (remaining < 0) throw Error('解压后的文档过大')
      return true
    },
  })
  const dictionary: string[] = [],
    output: string[] = []
  for (const name of Object.keys(parts).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))) {
    const parser = new SaxesParser()
    let shared = false,
      item = '',
      current = '',
      hidden = 0
    const strings = name === 'xl/sharedStrings.xml'
    parser.on('opentag', tag => {
      current = tag.name.split(':').at(-1)!
      if (current === 'c') shared = tag.attributes.t === 's'
      if (current === 'script' || current === 'style') hidden++
    })
    parser.on('text', text => {
      if (hidden || !text.trim()) return
      if (strings && current === 't') item += text
      else if (current === 'v') output.push(shared ? (dictionary[Number(text)] ?? '') : text)
      else if (current === 't' || ext === '.epub') output.push(text)
    })
    parser.on('closetag', tag => {
      const local = tag.name.split(':').at(-1)!
      if (strings && local === 'si') {
        dictionary.push(item)
        item = ''
      }
      if (local === 'script' || local === 'style') hidden--
      if (local === 'c') output.push('\t')
      if (['p', 'row', 'br', 'tr', 'div', 'li'].includes(local)) output.push('\n')
      current = ''
    })
    parser.write(strFromU8(parts[name]).replaceAll('&nbsp;', ' ')).close()
    output.push('\n')
  }
  return output.join('')
}

async function extract(bytes: Uint8Array, ext: string) {
  if (ext === '.pdf') {
    const { extractText } = await import('unpdf')
    return (await extractText(bytes, { mergePages: true })).text
  }
  if (ext === '.rtf') {
    const parse = createRequire(import.meta.url)('rtf-parser')
    return new Promise<string>((resolve, reject) =>
      parse.string(Buffer.from(bytes).toString('latin1'), (error: Error | null, doc: RtfNode) =>
        error ? reject(error) : resolve(rtf(doc)),
      ),
    )
  }
  return office(bytes, ext)
}

if (parentPort) {
  const text = await extract(workerData.bytes, workerData.ext)
  if (!text.trim()) throw Error('未提取到文本')
  parentPort.postMessage(text)
}
