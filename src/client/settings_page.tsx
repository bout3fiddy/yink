// Settings: what the person tells every agent, how each agent asks before it acts, the devices
// that may open the boards, and this Mac's voice and address. Plain lists: a row says
// what a thing is set to and opens the few choices for it. The only field is the prompt's.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { use_visit } from './visit'
import { Fold, use_turn } from './motion'
import { icon_check_small, icon_copy, icon_update } from './icons'
import {
  asks_words,
  hear_words,
  prompt_length_max,
  settings_read,
  write,
  type AgentSet,
  type Asks,
  type Hear,
  type Settings,
} from './settings_data'
import { canvas_paper_choose, paper_words, use_canvas_paper } from './canvas_paper'
import { DevicesSection, PairPage } from './settings_devices'
import {
  Choices,
  KeptField,
  OpenRow,
  SaidRow,
  Section,
  SettingsFrame,
  SwitchRow,
} from './settings_parts'
import { text_copy } from './text_copy'
import { Spinner } from './spinner'
import { release_newer, update_waits, use_update, type Update } from './update_data'
import './settings_page.css'
import { Button } from './button'
import { use_features } from './features_data'
import { use_profile_name } from './multiplayer_data'
import { PersonDisc } from './multiplayer_owner'
import { person_name_length_max } from '../shared/multiplayer'

type View = { at: 'top' } | { at: 'agent'; name: string } | { at: 'voice' } | { at: 'pair' }
const top: View = { at: 'top' }

export function SettingsPage({ entry, onHome }: { entry: number; onHome: () => void }) {
  const [loaded, reload] = use_settings()
  const settings = loaded.settings
  const flags = use_features()
  const mp_on = flags?.multiplayer === true
  const profile = use_profile_name(mp_on)
  // Selecting Settings again leaves a detail even if Follow never changed
  // the address. A repeated remote selection must keep the detail open.
  const [detail, select] = useState<{ entry: number; view: View } | null>(null)
  const view = detail?.entry === entry ? detail.view : top
  const view_set = (view: View) => select({ entry, view })
  const back = () => select(null)
  // Turned to one of its own pages and back, the place stands and the page rises in.
  const turn = use_turn(view.at === 'agent' ? `agent ${view.name}` : view.at)
  const turned = (page: ReactNode) => (
    <div className="page-turn" ref={turn}>
      {page}
    </div>
  )

  if (settings === null) {
    return turned(
      <SettingsFrame title="Settings" back="Home" onBack={onHome}>
        {loaded.failed && <SettingsUnread onRetry={reload} />}
      </SettingsFrame>,
    )
  }

  const agent = view.at === 'agent' ? settings.agents.find((one) => one.name === view.name) : null

  if (agent) return turned(<AgentPage agent={agent} onBack={back} onKept={reload} />)

  if (view.at === 'voice') {
    return turned(<VoicePage hear={settings.voice.hear} onBack={back} onKept={reload} />)
  }

  if (view.at === 'pair') return turned(<PairPage link={settings.link} onBack={back} />)

  return turned(
    <SettingsFrame title="Settings" back="Home" onBack={onHome}>
      <div className="settings__columns">
        <div className="settings__column">
          <Fold open={mp_on && profile.loaded}>
            <NameSection profile={profile} />
          </Fold>
          <Section name="System prompt">
            <KeptField
              label="System prompt"
              placeholder="What every agent should know"
              length_max={prompt_length_max}
              kept={settings.prompt}
              save={(text) => write('/api/settings/prompt', { text })}
            />
          </Section>
          <AgentsSection
            agents={settings.agents}
            onOpen={(name) => view_set({ at: 'agent', name })}
          />
        </div>
        <div className="settings__column">
          <DevicesSection onPair={() => view_set({ at: 'pair' })} />
          <CanvasSection />
          <MacSection settings={settings} onView={view_set} onKept={reload} />
        </div>
      </div>
    </SettingsFrame>,
  )
}

function SettingsUnread({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="settings__column" data-alone="true">
      <p className="settings__refusal">
        Settings could not be read. Check the computer, then retry.
      </p>
      <Button kind="action" onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}

type AgentsProps = { agents: readonly AgentSet[]; onOpen: (name: string) => void }

function AgentsSection({ agents, onOpen }: AgentsProps) {
  if (agents.length === 0) return null

  return (
    <Section name="Agents">
      <div className="settings__list">
        {agents.map(({ name, model, permissions }) => (
          <OpenRow
            key={name}
            name={name}
            value={agent_said(model, permissions)}
            onOpen={() => onOpen(name)}
          />
        ))}
      </div>
    </Section>
  )
}

// An agent's row, as one would say it: its model, then how it asks before it acts.
function agent_said(model: string | null, permissions: Asks): string {
  const asks = asks_words[permissions]
  return model ? `${model}, ${asks.toLowerCase()}` : asks
}

// Your name, one line, and how a guest sees it beside the disc they meet you by.
function NameSection({ profile }: { profile: ReturnType<typeof use_profile_name> }) {
  return (
    <Section name="Your name">
      <KeptField
        label="Your name"
        placeholder="What agents and guests call you"
        length_max={person_name_length_max}
        kept={profile.name}
        save={profile.save}
        one_line
        shown={(name) =>
          name.trim() !== '' && (
            <p className="settings__seen">
              Guests see you as
              <PersonDisc name={name.trim()} owner />
              <strong>{name.trim()}</strong>
            </p>
          )
        }
      />
    </Section>
  )
}

// The settings as the Mac has them, and a way to read them again after one is changed.
const settings_poll_ms = 5000

type SettingsState = {
  readonly settings: Settings | null
  readonly failed: boolean
}

function use_settings(): [SettingsState, () => void] {
  const [state, state_set] = useState<SettingsState>({ settings: null, failed: false })
  const [asked, asked_set] = useState(0)
  use_visit((gone) => {
    let phase: 'idle' | 'reading' | 'closed' = 'idle'
    const closed = () => phase === 'closed'
    const read = async () => {
      if (phase !== 'idle') return
      phase = 'reading'
      const next = await settings_read(gone)
      if (closed()) return
      phase = 'idle'
      if (next.ok) state_set({ settings: next.value, failed: false })
      else state_set((now) => {
        if (now.settings !== null || now.failed) return now
        return { settings: null, failed: true }
      })
    }
    void read()
    const timer = window.setInterval(() => void read(), settings_poll_ms)
    return () => {
      phase = 'closed'
      window.clearInterval(timer)
    }
  }, [asked])
  return [state, useCallback(() => asked_set((count) => count + 1), [])]
}

// A choice made while a save is in flight owns the next response. The
// previous write can still change the Mac, so it always prompts a refresh.
type Preference =
  | { phase: 'choosing' | 'saving' | 'saved' }
  | { phase: 'refused'; message: string }

function use_preference(refresh: () => void) {
  const [state, set] = useState<Preference>({ phase: 'choosing' })
  const pending = useRef<Promise<void> | null>(null)
  const change = () => set({ phase: 'choosing' })
  const save = async (path: string, value: object) => {
    const saving = { phase: 'saving' } as const
    set(saving)
    const previous = pending.current
    const request = (async () => {
      if (previous !== null) await previous
      const said = await write(path, value)
      const next: Preference =
        said === null ? { phase: 'saved' } : { phase: 'refused', message: said }
      set(current => current === saving ? next : current)
      refresh()
    })()
    pending.current = request
    await request
  }
  const refusal = state.phase === 'refused' ? state.message : null
  return { refusal, change, save, saved: state.phase === 'saved' }
}

type AgentProps = { agent: AgentSet; onBack: () => void; onKept: () => void }

// Each agent starts in its board folder, regardless of the model or permission choice.
function AgentPage({ agent, onBack, onKept }: AgentProps) {
  const { refusal, save } = use_preference(onKept)
  const choose = (permissions: Asks) =>
    save('/api/settings/agent', { name: agent.name, permissions })
  return (
    <SettingsFrame title={agent.name} back="Settings" onBack={onBack}>
      <div className="settings__column" data-alone="true">
        <Section name="Before it acts">
          <Choices
            name="Before it acts"
            chosen={agent.permissions}
            words={asks_words}
            onChoose={(value) => void choose(value)}
          />
          {refusal !== null && <p className="settings__refusal">{refusal}</p>}
        </Section>
        <Section name="Set on the computer">
          <div className="settings__list">
            <SaidRow name="Model" value={agent.model ?? 'Its own'} />
            <SaidRow name="Starts in" value="Board folder" />
          </div>
        </Section>
      </div>
    </SettingsFrame>
  )
}

type VoiceProps = { hear: Hear | null; onBack: () => void; onKept: () => void }

// Where recordings become words. A service needs its key, asked of the service before it is
// kept; the key is never shown again.
function VoicePage({ hear, onBack, onKept }: VoiceProps) {
  const [chosen, chosen_set] = useState<Hear | null>(hear)
  const [key, key_set] = useState('')
  const { refusal, change, save, saved } = use_preference(onKept)
  useEffect(() => {
    if (saved) key_set('')
  }, [saved])
  const keep = (to: Hear, with_key?: string) =>
    save('/api/settings/voice', { hear: to, key: with_key })
  const choose = (to: Hear) => {
    chosen_set(to)
    change()

    if (to === 'here') void keep(to)
  }
  const service = chosen !== null && chosen !== 'here' && (chosen !== hear || key !== '')
  return (
    <SettingsFrame title="Voice heard by" back="Settings" onBack={onBack}>
      <div className="settings__column" data-alone="true">
        <Choices name="Voice heard by" chosen={chosen} words={hear_words} onChoose={choose} />
        {service && (
          <form
            className="settings__key"
            onSubmit={(event) => {
              event.preventDefault()
              void keep(chosen, key.trim())
            }}
          >
            <input
              className="settings__field"
              type="password"
              autoComplete="off"
              aria-label={`${hear_words[chosen]} key`}
              placeholder="Key"
              value={key}
              onChange={(event) => {
                change()
                key_set(event.target.value)
              }}
            />
            <Button
              kind="pill"
              type="submit"
              className="settings__press"
              disabled={key.trim() === ''}
            >
              Save
            </Button>
          </form>
        )}
        {refusal !== null && <p className="settings__refusal">{refusal}</p>}
      </div>
    </SettingsFrame>
  )
}

// The paper under every board on this device. An open board changes with the press.
function CanvasSection() {
  const paper = use_canvas_paper()
  return (
    <Section name="Canvas on this device">
      <Choices
        name="Canvas on this device"
        chosen={paper}
        words={paper_words}
        onChoose={canvas_paper_choose}
      />
    </Section>
  )
}

type MacProps = { settings: Settings; onView: (view: View) => void; onKept: () => void }

function MacSection({ settings, onView, onKept }: MacProps) {
  const [copied, copied_set] = useState(false)
  const { voice, version } = settings

  // The Mac's address as a paired device opens it: at Home. The bare address is the Mac's own
  // screen, which showed the person whichever board came first.
  const link = settings.link === null ? null : `${settings.link}/`
  const copy = async () => {
    if (link !== null && (await text_copy(link))) copied_set(true)
  }
  return (
    <Section name="This computer">
      <div className="settings__list">
        <OpenRow
          name="Voice heard by"
          value={voice.hear === null ? 'Not set' : hear_words[voice.hear]}
          onOpen={() => onView({ at: 'voice' })}
        />
        <KeepRow kept={voice.keep} onKept={onKept} />
        {link !== null && (
          <Button kind="row" className="settings__row" onClick={() => void copy()}>
            <span className="settings__row-name">Link</span>
            <span className="settings__row-value">{link.replace('https://', '')}</span>
            <span className="settings__row-end" aria-label={copied ? 'Copied' : 'Copy link'}>
              {copied ? icon_check_small : icon_copy}
            </span>
          </Button>
        )}
        <SaidRow name="Version" value={version} />
        <UpdateRow />
      </div>
    </Section>
  )
}

// Whether voice messages stay on the computer a while after they are heard. The switch turns
// under the finger, and back if the computer would not have it.
function KeepRow({ kept, onKept }: { kept: boolean; onKept: () => void }) {
  const [chosen, chosen_set] = useState(kept)
  const { refusal, save } = use_preference(onKept)
  const on = refusal === null ? chosen : kept
  const turn = () => {
    chosen_set(!on)
    void save('/api/settings/voice-keep', { keep: !on })
  }
  return (
    <>
      <SwitchRow on={on} label="Keep voice messages" className="settings__row" onToggle={turn}>
        <span className="settings__row-name">Keep voice messages</span>
        <span className="settings__row-value">{on ? '14 days' : ''}</span>
      </SwitchRow>
      {refusal !== null && <p className="settings__refusal">{refusal}</p>}
    </>
  )
}

// A newer release, and the press that updates the Mac to it; while it updates, what it is doing;
// after, that it did, or why it did not. Nothing at all when this Mac is on the latest.
function UpdateRow() {
  const { update, refusal, start, check_failed, retry } = use_update()
  const said = update_said(update, refusal)

  if (said === null && check_failed) {
    return (
      <Button
        kind="row"
        className="settings__row settings__update"
        data-state="ready"
        onClick={retry}
      >
        <span className="settings__row-icon">{icon_update}</span>
        <span className="settings__update-words">
          <span className="settings__update-name">Could not check for updates</span>
          <span className="settings__update-note">Tap to try again.</span>
        </span>
      </Button>
    )
  }

  if (said === null) return null

  const lines = (
    <span className="settings__update-words">
      <span className="settings__update-name">{said.name}</span>
      <span className="settings__update-note">{said.note}</span>
    </span>
  )

  if (said.press) {
    return (
      <Button
        kind="row"
        className="settings__row settings__update"
        data-state="ready"
        onClick={() => void start()}
      >
        <span className="settings__row-icon">{icon_update}</span>
        {lines}
      </Button>
    )
  }

  return (
    <div className="settings__said settings__update" data-state={said.state} aria-live="polite">
      <span className="settings__row-icon">{update_icon(said.state)}</span>
      {lines}
    </div>
  )
}

type Said = { name: string; note: string; press: boolean; state: string }

function update_said(update: Update | null, refusal: string | null): Said | null {
  if (update === null) return null

  const { latest, state } = update

  if (state === 'updating') {
    const name = latest === null ? 'Updating' : `Updating to ${latest}`
    return { name, note: 'Getting it, then restarting the board.', press: false, state }
  }

  if (state === 'done') {
    const note = update.from === null ? 'Just now.' : `Just now, from ${update.from}.`
    return { name: 'Updated', note, press: false, state }
  }

  if (latest === null || !release_newer(latest, update.version)) return null

  if (update.refused !== null) {
    return { name: `${latest} is out`, note: update.refused, press: false, state: 'refused' }
  }

  const note =
    refusal ?? (state === 'failed' && update.words !== null ? `Not updated: ${update.words}` : null)
  const name = `Update to ${latest}`
  const press = update_waits(update)
  return { name, note: note ?? 'The board restarts. Agents carry on.', press, state: 'ready' }
}

function update_icon(state: string) {
  if (state === 'done') return icon_check_small

  return state === 'updating' ? <Spinner /> : icon_update
}
