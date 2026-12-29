import fs from 'node:fs'
import path from 'node:path'

const run_folder_prefix = 'bun-test-'
const run_folder_pattern = /^bun-test-(\d+)$/

export function run_folder_name(pid: number): string {
  return `${run_folder_prefix}${pid}`
}

function process_alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function runs_ended_remove(system: string): number {
  let removed = 0
  for (const name of fs.readdirSync(system)) {
    const match = run_folder_pattern.exec(name)
    if (match === null || process_alive(Number(match[1]))) continue
    const folder = path.join(system, name)
    const stat = fs.lstatSync(folder, { throwIfNoEntry: false })
    if (!stat?.isDirectory() || stat.uid !== process.getuid!()) continue
    fs.rmSync(folder, { recursive: true, force: true })
    removed++
  }
  return removed
}

export function run_folder_make(system: string): string {
  const folder = path.join(system, run_folder_name(process.pid))
  fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(folder, { mode: 0o700 })
  return folder
}
