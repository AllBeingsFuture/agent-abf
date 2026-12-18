export type FileChange = { path: string; status: string; added?: number; removed?: number; binary?: boolean }
export type ChangeList = {
  files: FileChange[]
  commits: { hash: string; title: string }[]
  head: string
  partial: boolean
}
export type FilePatch = { patch: string; truncated: boolean }

export type PatchLine = { before?: number; after?: number; text: string }
export type PatchRow = { meta?: string; left?: PatchLine; right?: PatchLine }

// Interpret markers only inside a hunk. Source lines can themselves start with
// '+++' or '---'. Preserve the original text and both sets of line numbers.
export function patchRows(patch: string, split: boolean) {
  const rows: PatchRow[] = []
  let before = 0, after = 0, inHunk = false
  let removed: PatchLine[] = [], added: PatchLine[] = []
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++)
      rows.push({ left: removed[i], right: added[i] })
    removed = []
    added = []
  }
  for (const raw of patch.replace(/\n$/, '').split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw)
    if (hunk) {
      flush()
      inHunk = true
      before = Number(hunk[1])
      after = Number(hunk[2])
      rows.push({ meta: raw })
    } else if (!inHunk || !/^[ +\-]/.test(raw)) {
      flush()
      if (raw.startsWith('diff ')) inHunk = false
      if (raw && !/^(diff --git |index |--- |\+\+\+ )/.test(raw)) rows.push({ meta: raw })
    } else {
      const text = raw.slice(1)
      if (raw[0] === '-') {
        const line = { text, before: before++ }
        if (split) removed.push(line)
        else rows.push({ left: line })
      } else if (raw[0] === '+') {
        const line = { text, after: after++ }
        if (split) added.push(line)
        else rows.push({ right: line })
      } else {
        flush()
        const line = { text, before: before++, after: after++ }
        rows.push({ left: line, right: line })
      }
    }
  }
  flush()
  return rows
}
