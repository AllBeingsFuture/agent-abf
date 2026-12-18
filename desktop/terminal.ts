import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { Task } from './shared.js'

// macOS system Ruby provides a PTY without an Electron-specific native addon.
// Only the user-controlled shell receives input. The bridge accepts JSON lines.
const bridge = `
STDOUT.sync = true
STDOUT.binmode
reader, writer, pid = PTY.spawn(File.executable?('/bin/zsh') ? '/bin/zsh' : '/bin/bash', '-il')
begin
  reader.winsize = ARGV.map(&:to_i)
  Thread.new do
    begin
      STDIN.each_line do |line|
        packet = JSON.parse(line)
        if packet.is_a?(String)
          writer.write(packet)
          writer.flush
        else
          reader.winsize = packet
        end
      end
    ensure
      Process.kill('HUP', pid) rescue nil
      reader.close rescue nil
    end
  end
  loop { STDOUT.write(reader.readpartial(16384)) }
rescue EOFError, Errno::EIO, IOError
ensure
  writer.close rescue nil
  reader.close rescue nil
  Process.wait(pid) rescue nil
end
`

type Session = {
  child: ChildProcessWithoutNullStreams
  key: string
  history: string
  offset: number
  running: boolean
}
const sessions = new Map<string, Session>()

export function activeTerminal(id: string) {
  const session = sessions.get(id)
  return session?.running ? session.key : undefined
}

export function closeTerminal(id: string) {
  const session = sessions.get(id)
  sessions.delete(id)
  if (!session?.running) return
  const { child } = session
  child.stdin.end()
  // Closing the PTY master also hangs up the foreground job.
  const force = setTimeout(() => child.kill('SIGKILL'), 500)
  force.unref()
  child.once('close', () => clearTimeout(force))
}

export function closeTerminals() {
  for (const id of sessions.keys()) closeTerminal(id)
}

function size(d: any) {
  if (!Number.isInteger(d.rows) || !Number.isInteger(d.cols) ||
      d.rows < 1 || d.cols < 2 || d.rows > 1000 || d.cols > 2000)
    throw Error('终端尺寸无效。')
  return [d.rows, d.cols]
}

function start(t: Task, d: any) {
  if (!isAbsolute(t.cwd) || t.archived) throw Error('任务工作目录不可用。')
  if (process.platform === 'win32') throw Error('The integrated terminal is unavailable on Windows.')
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }
  const child = spawn('/usr/bin/ruby', [
    '--disable-gems', '-rpty', '-rio/console', '-rjson', '-e', bridge, ...size(d).map(String),
  ], { cwd: t.cwd, env })
  const session: Session = { child, key: randomUUID(), history: '', offset: 0, running: true }
  function append(chunk: string) {
    session.offset += chunk.length
    session.history = (session.history + chunk).slice(-128 * 1024)
  }
  child.stdout.setEncoding('utf8').on('data', append)
  child.stderr.setEncoding('utf8').on('data', append)
  child.stdin.on('error', () => child.kill())
  child.on('error', (error) => append('终端启动失败 ' + error.message))
  child.once('close', () => {
    session.running = false
    append('\r\n[终端已退出]\r\n')
  })
  sessions.set(t.id, session)
  return session
}

export function terminal(op: string, t: Task, d: any) {
  if (op !== 'terminal') throw Error('无效操作。')
  let session = sessions.get(t.id)
  if (d.cmd === 'start' && !session?.running) session = start(t, d)
  if (d.cmd === 'read' || d.cmd === 'start') {
    if (!session) return { running: false, key: '', offset: 0, text: '' }
    const { running, key, offset, history } = session
    const count = key === d.key ? offset - d.offset : history.length
    return { running, key, offset, text: count > 0 ? history.slice(-count) : '' }
  }
  if (!session?.running || session.key !== d.key) throw Error('终端已关闭。')
  if (d.cmd === 'stop') {
    closeTerminal(t.id)
    return true
  }
  if (d.cmd !== 'resize' && (d.cmd !== 'input' || typeof d.input !== 'string' || d.input.length > 1048576))
    throw Error('终端输入无效或过长。')
  const stdin = session.child.stdin
  if (!stdin.writable || stdin.writableLength > 1048576) throw Error('终端繁忙，请稍后再试。')
  stdin.write(JSON.stringify(d.cmd === 'resize' ? size(d) : d.input) + '\n')
  return true
}
