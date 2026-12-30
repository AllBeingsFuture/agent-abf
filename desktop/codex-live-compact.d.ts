// Only the interfaces used by abf from the pinned, JavaScript-only package.
declare module 'codex-live-compact/src/mcp-server.js' {}
declare module 'codex-live-compact/src/ingress.js' {
  export function archive(home: string, id: string, bytes: Buffer): { sample: string; target: string } | undefined
}
declare module 'codex-live-compact/src/index.js' {
  export function handle(home: string, event: unknown): {
    hookSpecificOutput?: { updatedInput?: { command: string } }
  }
}
declare module 'codex-live-compact/src/context.js' {
  export function context(home: string, session: string, args:
    { action: 'freeze'; freeze: boolean } | { action: 'preset'; preset: string }): unknown
}
declare module 'codex-live-compact/src/shell-runner.js' {
  export function run(home: string, session: string, command: string): Promise<void>
}
declare module 'codex-live-compact/src/shadow.js' {
  export function session(id: string): string
  export function readFile(path: string, max: number): Buffer
  export function locked<T>(dir: string, fn: () => T): T
}
