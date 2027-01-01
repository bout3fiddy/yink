import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { use_visit } from './visit'
import { Fold, use_turn } from './motion'
import { icon_check_small, icon_copy, icon_newer, icon_update } from './icons'
import { offer_take, page_renew, use_offer } from './kept_page'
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
  const save_prompt = (text: string) => write('/api/settings/prompt', { text }).then((said) => {
    if (said === null) reload()
    return said
  })
  const settings = loaded.settings
  const flags = use_features()
  const mp_on = flags?.multiplayer === true
  const profile = use_profile_name(mp_on)
  const [detail, select] = useState<{ entry: number; view: View } | null>(null)
  const view = detail?.entry === entry ? detail.view : top
  const view_set = (view: View) => select({ entry, view })
  const back = () => select(null)
  const turn = use_turn(view.at === 'agent' ? `agent ${view.name}` : view.at)
  const turned = (page: ReactNode) => <div className="page-turn" ref={turn}>{page}</div>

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
    return turned(
      <VoicePage hear={settings.voice.hear} snapshot={settings} onBack={back} onKept={reload} />,
    )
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
              save={save_prompt}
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
          <DeviceSection />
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
      <DeviceSection />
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

function agent_said(model: string | null, permissions: Asks): string {
  const asks = asks_words[permissions]
  return model ? `${model}, ${asks.toLowerCase()}` : asks
}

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

const settings_poll_ms = 5000

type SettingsState = {
  readonly settings: Settings | null
  readonly failed: boolean
}

function use_settings(): [SettingsState, () => void] {
  const [state, state_set] = useState<SettingsState>({ settings: null, failed: false })
  const [asked, asked_set] = useState(0)
  const serial = useRef(0)
  const accept_from = useRef(0)
  use_visit((gone) => {
    let phase: 'idle' | 'reading' | 'closed' = 'idle'
    const closed = () => phase === 'closed'
    const read = async () => {
      if (phase !== 'idle') return
      phase = 'reading'
      const reading = ++serial.current
      const next = await settings_read(gone)
      if (closed() || reading < accept_from.current) return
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
  const reload = useCallback(() => {
    accept_from.current = serial.current + 1
    asked_set((count) => count + 1)
  }, [])
  return [state, reload]
}

type Preference =
  | { phase: 'choosing' | 'saving' | 'saved' }
  | { phase: 'refused'; message: string }

function use_preference(refresh: () => void, witness?: unknown) {
  const [state, set] = useState<Preference>({ phase: 'choosing' })
  const [writing, writing_set] = useState(false)
  const pending = useRef<Promise<void> | null>(null)
  const confirmed = useRef<{ path: string; value: object } | null>(null)
  const witnessed = useRef(witness)
  if (witnessed.current !== witness) {
    witnessed.current = witness
    confirmed.current = null
  }
  const change = () => set({ phase: 'choosing' })
  const save = async (path: string, value: object) => {
    const saving = { phase: 'saving' } as const
    set(saving)
    writing_set(true)
    const previous = pending.current
    const request = (async () => {
      if (previous !== null) await previous
      const said = await write(path, value)
      if (said === null) confirmed.current = { path, value }
      const next: Preference =
        said === null ? { phase: 'saved' } : { phase: 'refused', message: said }
      set(current => current === saving ? next : current)
      refresh()
    })()
    pending.current = request
    try {
      await request
    } finally {
      if (pending.current === request) writing_set(false)
    }
  }
  const confirmed_for = (path: string): Record<string, unknown> | null => {
    const last = confirmed.current
    return last?.path === path ? last.value as Record<string, unknown> : null
  }
  const refusal = state.phase === 'refused' ? state.message : null
  return {
    refusal,
    change,
    save,
    saved: state.phase === 'saved',
    saving: writing,
    confirmed: confirmed_for,
  }
}

function use_read_after_save(snapshot: Settings, saved: boolean): boolean {
  const [settled, settled_set] = useState({ saved: false, snapshot })
  useEffect(() => {
    settled_set((now) => now.saved === saved ? now : { saved, snapshot })
  }, [saved, snapshot])
  return saved && settled.saved && settled.snapshot !== snapshot
}

type AgentProps = { agent: AgentSet; onBack: () => void; onKept: () => void }

function AgentPage({ agent, onBack, onKept }: AgentProps) {
  const { refusal, save, confirmed } = use_preference(onKept, agent)
  const choose = (permissions: Asks) =>
    save('/api/settings/agent', { name: agent.name, permissions })
  const previous = confirmed('/api/settings/agent')?.permissions
  const chosen = refusal !== null &&
    (previous === 'ask' || previous === 'auto' || previous === 'never-ask')
    ? previous : agent.permissions
  return (
    <SettingsFrame title={agent.name} back="Settings" onBack={onBack}>
      <div className="settings__column" data-alone="true">
        <Section name="Before it acts">
          <Choices
            name="Before it acts"
            chosen={chosen}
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

type VoiceProps = {
  hear: Hear | null
  snapshot: Settings
  onBack: () => void
  onKept: () => void
}

function VoicePage({ hear, snapshot, onBack, onKept }: VoiceProps) {
  const [chosen, chosen_set] = useState<Hear | null>(hear)
  const [edited, edited_set] = useState(false)
  const [key, key_set] = useState('')
  const { refusal, change, save, saved, saving } = use_preference(onKept)
  const read = use_read_after_save(snapshot, saved)
  const heard = useRef(hear)
  const shown = edited ? chosen : hear
  useEffect(() => { if (saved) key_set('') }, [saved])
  useEffect(() => {
    const moved = heard.current !== hear
    if (saving) return
    heard.current = hear
    if (!edited) return
    if (read || (key === '' && chosen === hear)) edited_set(false)
    else if (refusal !== null && moved) {
      edited_set(false)
      key_set('')
    }
  }, [hear, edited, key, chosen, saving, read, refusal])
  const keep = (to: Hear, with_key?: string) =>
    save('/api/settings/voice', { hear: to, key: with_key })
  const choose = (to: Hear) => {
    chosen_set(to)
    edited_set(true)
    change()

    if (to === 'here') void keep(to)
  }
  const service = shown === null || shown === 'here' ? null : shown
  return (
    <SettingsFrame title="Voice heard by" back="Settings" onBack={onBack}>
      <div className="settings__column" data-alone="true">
        <Choices name="Voice heard by" chosen={shown} words={hear_words} onChoose={choose} />
        {service !== null && (service !== hear || key !== '') && (
          <form
            className="settings__key"
            onSubmit={(event) => {
              event.preventDefault()
              void keep(service, key.trim())
            }}
          >
            <input
              className="settings__field"
              type="password"
              autoComplete="off"
              aria-label={`${hear_words[service]} key`}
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

const reload_words = {
  none: { name: 'Reload Yink', note: 'Loads the newest page on this device.' },
  ready: { name: 'Reload Yink', note: 'A newer page is ready.' },
  asking: { name: 'Reloading', note: 'Looking for the newest page.' },
  saving: { name: 'Saving first', note: 'Tap to stay on this page.' },
  loading: { name: 'Reloading', note: 'Loading the newest page.' },
}

function DeviceSection() {
  const offer = use_offer()
  const [asking, asking_set] = useState(false)
  const at = asking && offer !== 'saving' && offer !== 'loading' ? 'asking' : offer
  const press = () => {
    if (at === 'asking' || at === 'loading') return
    if (at === 'saving') return offer_take()
    asking_set(true)
    void page_renew().finally(() => asking_set(false))
  }
  const still = at === 'none' || at === 'ready'
  return (
    <Section name="This device">
      <div className="settings__list">
        <PressRow
          icon={still ? icon_newer : <Spinner />}
          {...reload_words[at]}
          onPress={press}
        />
      </div>
    </Section>
  )
}

type PressProps = { icon: ReactNode; name: string; note: string; onPress: () => void }

function PressRow({ icon, name, note, onPress }: PressProps) {
  return (
    <Button
      kind="row"
      className="settings__row settings__update"
      data-state="ready"
      onClick={onPress}
    >
      <span className="settings__row-icon">{icon}</span>
      <UpdateWords name={name} note={note} />
    </Button>
  )
}

function UpdateWords({ name, note }: { name: string; note: string }) {
  return (
    <span className="settings__update-words" aria-live="polite">
      <span className="settings__update-name">{name}</span>
      <span className="settings__update-note">{note}</span>
    </span>
  )
}

type MacProps = { settings: Settings; onView: (view: View) => void; onKept: () => void }

function MacSection({ settings, onView, onKept }: MacProps) {
  const [copied, copied_set] = useState(false)
  const { voice, version } = settings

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
        <KeepRow kept={voice.keep} snapshot={settings} onKept={onKept} />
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

function KeepRow({
  kept,
  snapshot,
  onKept,
}: {
  kept: boolean
  snapshot: Settings
  onKept: () => void
}) {
  const [chosen, chosen_set] = useState(kept)
  const [edited, edited_set] = useState(false)
  const { refusal, save, saved, saving, confirmed } = use_preference(onKept, snapshot)
  const read = use_read_after_save(snapshot, saved)
  const previous = confirmed('/api/settings/voice-keep')?.keep
  const based = typeof previous === 'boolean' ? previous : kept
  const on = refusal !== null ? based : edited ? chosen : kept
  useEffect(() => {
    if (!edited || saving) return
    if (refusal !== null || read || chosen === kept) edited_set(false)
  }, [chosen, kept, edited, saving, refusal, read])
  const turn = () => {
    const next = !on
    chosen_set(next)
    edited_set(true)
    void save('/api/settings/voice-keep', { keep: next })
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

function UpdateRow() {
  const { update, refusal, start, check_failed, retry } = use_update()
  const said = update_said(update, refusal)

  if (said === null && check_failed) {
    return (
      <PressRow
        icon={icon_update}
        name="Could not check for updates"
        note="Tap to try again."
        onPress={retry}
      />
    )
  }

  if (said === null) return null

  const { name, note } = said
  if (said.press) {
    return (
      <PressRow icon={icon_update} name={name} note={note} onPress={() => void start()} />
    )
  }

  return (
    <div className="settings__said settings__update" data-state={said.state} aria-live="polite">
      <span className="settings__row-icon">{update_icon(said.state)}</span>
      <UpdateWords name={name} note={note} />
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
