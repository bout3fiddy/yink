import { afterAll } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import { run_folder_make, runs_ended_remove } from './run_folder'

const system = os.tmpdir()
runs_ended_remove(system)
const run_folder = run_folder_make(system)
process.env.TMPDIR = run_folder

let watching = false
let ended = false
afterAll(() => {
  try {
    fs.rmSync(run_folder, { recursive: true, force: true })
  } catch (error) {
    console.error(`The run's temporary folder stays, to go next run: ${(error as Error).message}`)
  }
  ended = true
  if (watching) return
  watching = true
  Bun.plugin({
    name: 'repeated test folder',
    setup(build) {
      build.onResolve({ filter: /[._](test|spec)\.[cm]?[jt]sx?$/i }, () => {
        if (ended) run_folder_make(system)
        ended = false
        return undefined
      })
    },
  })
})
