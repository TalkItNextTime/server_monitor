import { rmSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'

// Stops the seeded server and removes the temp workspace created in setup.
export default function globalTeardown() {
  const handle = (globalThis as Record<string, unknown>).__SM_PW as
    | { child: ChildProcess; workDir: string; serverBin: string }
    | undefined
  if (!handle) return
  try {
    handle.child.kill()
  } catch {
    // already exited
  }
  try {
    rmSync(handle.workDir, { recursive: true, force: true })
  } catch {
    // best effort
  }
}
