export type Step = 'patch' | 'minor' | 'major'

const version_pattern = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/
const notes_count_max = 200
const note_letters_max = 240

function version_parts(version: string): [number, number, number] | null {
  const found = version_pattern.exec(version)
  if (found === null) return null
  return [Number(found[1]), Number(found[2]), Number(found[3])]
}

export function version_next(current: string, asked: string): string | null {
  const now = version_parts(current)
  if (now === null) return null
  const [major, minor, patch] = now
  if (asked === 'patch') return `${major}.${minor}.${patch + 1}`
  if (asked === 'minor') return `${major}.${minor + 1}.0`
  if (asked === 'major') return `${major + 1}.0.0`
  const next = version_parts(asked)
  if (next === null) return null
  const newer = next.findIndex((part, index) => part !== now[index])
  if (newer === -1 || (next[newer] as number) < (now[newer] as number)) return null
  return asked
}

export function release_notes(subjects: string[]): string {
  const lines: string[] = []
  for (const subject of subjects.slice(0, notes_count_max)) {
    const end = subject.search(/\.(\s|$)/)
    const sentence = (end === -1 ? subject : subject.slice(0, end)).trim()
    if (sentence === '') continue
    const cut = sentence.length > note_letters_max
    lines.push(`- ${cut ? `${sentence.slice(0, note_letters_max)}…` : sentence}`)
  }
  const more = subjects.length - notes_count_max
  if (more > 0) lines.push(`- and ${more} more`)
  return lines.join('\n')
}

const day_ms = 24 * 60 * 60 * 1000

export function release_too_soon(last_ms: number | null, now_ms: number): boolean {
  return last_ms !== null && now_ms - last_ms < day_ms
}

export function release_commit_wanted(bump: boolean, subject: string, version: string): boolean {
  return bump || subject.trim() !== `Release ${version}.`
}
