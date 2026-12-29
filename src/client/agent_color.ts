import type { CSSProperties } from 'react'

export const agent_colors = ['#946a1e', '#6e3f5c', '#3f5a80', '#2f6f6a', '#9a4a2a', '#5a5f2a']

export function agent_place(name: string | undefined, agents: readonly string[]): number {
  return Math.max(name === undefined ? -1 : agents.indexOf(name), 0)
}

export function agent_color(name: string | undefined, agents: readonly string[]): string {
  return agent_colors[agent_place(name, agents) % agent_colors.length]!
}

export const agent_tint = (name: string | undefined, agents: readonly string[]) =>
  ({ '--agent': agent_color(name, agents) }) as CSSProperties
