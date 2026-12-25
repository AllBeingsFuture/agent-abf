import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

if (process.platform === 'win32') {
  const csc = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  mkdirSync('build', { recursive: true })
  execFileSync(csc, [
    '/nologo', '/optimize+', '/platform:x64', '/out:' + join('build', 'abf-job.exe'), join('desktop', 'WindowsJob.cs'),
  ], { stdio: 'inherit', windowsHide: true })
}
