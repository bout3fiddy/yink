// Named outcomes for the control part of each operation. Counters, identity
// and data guards stay in the owning subsystem and its more detailed models.
import { boards } from './boards'
import { requests } from './requests'
import { agents } from './agents'
import { devices } from './devices'
import { chat } from './chat'
import { home } from './home'
import { gestures } from './gestures'
import { media } from './media'
import { network } from './network'
import { navigation } from './navigation'
import { rendering } from './rendering'
import { scripts } from './scripts'
import { install } from './install'
import { voice } from './voice'
import { site } from './site'

export const catalog = {
  ...boards, ...requests, ...agents, ...devices, ...chat, ...home, ...gestures, ...media,
  ...network, ...navigation, ...rendering, ...scripts, ...install, ...voice, ...site,
}

export type Behavior = keyof typeof catalog
export type Phase<K extends Behavior> = keyof (typeof catalog)[K]['states'] & string
type Transitions = Readonly<Record<string, Readonly<Record<string, string>>>>

// A missing event is disallowed. Ignored events that can arrive in normal
// operation have an explicit edge back to the same phase.
export function step<K extends Behavior>(id: K, phase: Phase<K>, event: string): Phase<K> | null {
  const states: Transitions = catalog[id].states
  const allowed = Object.hasOwn(states, phase) ? states[phase] : undefined
  if (!allowed || !Object.hasOwn(allowed, event)) return null
  return allowed[event] as Phase<K>
}
