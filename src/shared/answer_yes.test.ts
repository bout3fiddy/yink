import { expect, test } from 'bun:test'
import {
  answer_yes, yes_asks_max, yes_choice_max, yes_picks_all, yes_picks_none, yes_picks_valid,
  yes_repeats, yes_replied, yes_reply, yes_text_max,
} from './answer_yes'

const answer = [
  'Charts are drawn.', '', 'Asks:', '1. Push to main?', '2. Wide tables? [Swipe | Smaller text]',
].join('\n')
const asks = answer_yes(answer)!.asks

test('an answer’s last lines are read as its questions', () => {
  expect(answer_yes(answer)).toEqual({
    lead: 'Charts are drawn.',
    asks: [{ text: 'Push to main?' }, { text: 'Wide tables?', choices: ['Swipe', 'Smaller text'] }],
  })
  expect(answer_yes('Asks:\n1. Go on?\n')).toEqual({ lead: '', asks: [{ text: 'Go on?' }] })
})

test('what only resembles questions stays words', () => {
  for (const text of [
    'Asks:', 'Asks:\n2. Late?', 'Asks:\n1. One?\n\nMore.',
    'Asks:\n1. Same?\n2. Same?', 'Asks:\n1. Pick? [One]', 'Asks:\n1. Pick? [A | A]',
    `Asks:\n1. ${'a'.repeat(yes_text_max + 1)}`, 'Asks:\n1. Hidden \u202e?', 'No questions.',
  ]) expect(answer_yes(text)).toBeNull()

  const many = (count: number) =>
    `Asks:\n${Array.from({ length: count }, (_, n) => `${n + 1}. Q${n}?`).join('\n')}`
  expect(answer_yes(many(yes_asks_max))?.asks.length).toBe(yes_asks_max)
  expect(answer_yes(many(yes_asks_max + 1))).toBeNull()
})

test('small slips in how a block is laid out do not hide its questions', () => {
  const whole = [{ text: 'One?' }, { text: 'Two?', choices: ['A', 'b'.repeat(yes_choice_max)] }]
  const lines = `1. One?\n2. Two? [A | ${'b'.repeat(yes_choice_max)}]`
  for (const block of [
    `Asks:\n\n${lines}`, `**Asks:**\n${lines}`, `**Asks**:\n${lines.replace('\n', '\n\n')}`,
    `Asks\n${lines.replace(/(\d)\./g, '$1)')}`,
  ]) {
    expect(answer_yes(`Done.\n\n${block}`)).toEqual({ lead: 'Done.', asks: whole })
    expect(answer_yes(`Done.\n${block}\n`)?.asks).toEqual(whole)
  }
})

test('a go-ahead asked for in a sentence is a question too', () => {
  const alone = answer_yes('It is drawn.\n\n**Shall I build it?**')!
  expect(alone).toEqual({
    lead: 'It is drawn.', asks: [{ text: 'Shall I build it?' }], spoken: true,
  })
  expect(yes_repeats(alone, 'It is drawn.\n\n**Shall I build it?**')).toBe(false)
  for (const [text, ...asks] of [
    ['Shall I build this now? There the bots would walk.', 'Shall I build this now?'],
    ['**One thing: may I add the retry?** It gets a second try.', 'may I add the retry?'],
    ['Try it. If you do, shall I merge v2.1 of it?', 'If you do, shall I merge v2.1 of it?'],
    ['1. May I change it? It is one file.\n2. Should I delete the old ones?\n\nI carry on.',
      'May I change it?', 'Should I delete the old ones?'],
    ['```\nsh run\n```\n\nIt ran. Shall I keep it?', 'Shall I keep it?'],
  ] as const) {
    const read = answer_yes(text)!
    expect(read.asks.map((ask) => ask.text)).toEqual([...asks])
    expect(yes_repeats(read, text)).toBe(true)
    expect(yes_replied(read.asks, yes_reply(read.asks, yes_picks_all(read.asks)))?.rest).toBe('')
  }
})

test('what a plain yes or no does not answer stays words', () => {
  for (const text of [
    'Should I do it, or leave it to them?', 'Which colour do you want, and shall I build it?',
    'What should I change?', 'May I ask which one you like?', '> Shall I go?', 'I asked if I may.',
    '```\nShall I go?\n```', 'Shall I go?\n\nOne.\n\nTwo.\n\nThree.', '| Shall I go? |',
    'Done.\n\nComments on shapes:\n1. [shape:a] Shall I go?',
  ]) expect(answer_yes(text)).toBeNull()
})

test('every set of picks is read back as it was sent, with the words typed after it', () => {
  for (const first of [null, 0, 1]) {
    for (const second of [null, 0, 1]) {
      const picks = [first, second]
      const lines = yes_reply(asks, picks)

      if (first === null && second === null) {
        expect(lines).toBe('')
        continue
      }

      expect(yes_replied(asks, lines)).toEqual({ picks, rest: '' })
      const typed = `${lines}\n\nNot main yet.\nShow me.`
      expect(yes_replied(asks, typed)).toEqual({ picks, rest: 'Not main yet.\nShow me.' })
    }
  }
})

test('a question left alone is never a yes, nor is a yes in other words', () => {
  expect(yes_reply(asks, [null, 1])).toBe('2. Wide tables? Smaller text')
  expect(yes_replied(asks, 'yes, go ahead')).toBeNull()
  expect(yes_replied(asks, '1. Push to main? Not yet')).toBeNull()
  expect(yes_reply(asks, [1, null])).toBe('1. Push to main? No')
  expect(yes_reply([{ text: 'Go on?' }], [0])).toBe('Go on? Yes')
})

test('yes to all takes the choice the agent put first', () => {
  expect(yes_reply(asks, yes_picks_all(asks))).toBe('1. Push to main? Yes\n2. Wide tables? Swipe')
  expect(yes_reply(asks, yes_picks_none(asks))).toBe('')
  for (const bad of [[0], [0, 2], [2, 0], [0, -1], [0, 0.5], null, 'x'])
    expect(yes_picks_valid(asks, bad)).toBe(false)
})

test('code is read as code, whatever fence the chat accepts', () => {
  for (const text of [
    '~~~\nShall I go?\n~~~',
    '   ```\nShall I go?\n   ```',
    'Here:\n   ```\nShall I go?\n   ```',
    '```\nAsks:\n1. Shall I go?',
    '~~~\nAsks:\n1. Shall I go?\n~~~',
  ]) {
    expect(answer_yes(text)).toBeNull()
  }

  expect(answer_yes('```\ncode\n``` \n\nShall I go?')).toEqual({
    lead: '```\ncode\n```',
    asks: [{ text: 'Shall I go?' }],
    spoken: true,
  })
})

test('closing questions keep their thumbs in every list the chat renders', () => {
  for (const mark of ['- ', '* ', '+ ', '• ', '10. ', '11) ', '+\t', '  + ']) {
    const text = `Done.\n\n${mark}Shall I deploy?\n${mark}Shall I update the docs?`
    expect(answer_yes(text)).toEqual({
      lead: 'Done.',
      asks: [{ text: 'Shall I deploy?' }, { text: 'Shall I update the docs?' }],
      spoken: true,
    })
  }
})

test("a question under a quote or a table is read as the agent's own words", () => {
  const table = '| Page | State |\n|---|---|\n| Home | ready |'
  const quoted = '> Make it blue'
  const longer = 'Done.\n\n> Make it blue,\n> on the phone too\nThat is in. Shall I deploy it?'

  for (const text of [
    `${quoted}\nShall I deploy it?`,
    longer,
    '> Shall I build it?\nIt is built. Shall I deploy it?',
    `${table}\nShall I deploy it?`,
  ]) {
    const read = answer_yes(text)
    expect(read?.asks).toEqual([{ text: 'Shall I deploy it?' }])
    expect(read?.spoken).toBe(true)
  }

  expect(answer_yes(`${quoted}\nShall I deploy it?`)?.lead).toBe(quoted)
  expect(answer_yes(`${table}\nShall I deploy it?`)?.lead).toBe(table)
  expect(answer_yes(longer)?.lead).toContain('> on the phone too')

  for (const asked of [
    'Shall I deploy it?\n> Noted.',
    'Shall I deploy it?\n> Shall I update the docs?',
  ]) {
    expect(answer_yes(asked)?.asks).toEqual([{ text: 'Shall I deploy it?' }])
    expect(answer_yes(asked)?.lead).toBe(asked)
  }

  for (const text of [
    '> Shall I deploy it?',
    'You wrote:\n> Shall I deploy it?',
    '> Make it blue\nThat is in.\n> Done. Shall I deploy it?',
    'That is in.\n| Asked |\n|---|\n| Shall I deploy it? |',
    '| Asked | State |\n|---|---|\n| Shall I deploy it? | open |',
    'Done.\n\nComments on shapes:\n1. [shape:a] Done. Shall I deploy it?',
  ]) expect(answer_yes(text)).toBeNull()
})

import { yes_shown } from './answer_yes'

test('a question shows its code and words as the chat reads them', () => {
  for (const [asked, shown] of [
    ['Shall I delete `**/.env`?', 'Shall I delete **/.env?'],
    ['Shall I delete `**/.env?', 'Shall I delete `**/.env?'],
    ['Shall I delete **/.env?', 'Shall I delete **/.env?'],
    ['Shall I **delete** this?', 'Shall I delete this?'],
    ['Shall I run `` `**` ``?', 'Shall I run `**`?'],
  ] as const) expect(yes_shown(asked)).toBe(shown)

  expect(answer_yes('It ran. Shall I delete `**/.env`?')?.asks).toEqual([
    { text: 'Shall I delete `**/.env`?' },
  ])
  expect(answer_yes('It ran. Shall I delete **/.env?')?.asks).toEqual([
    { text: 'Shall I delete **/.env?' },
  ])
  expect(answer_yes('It ran. **Shall I delete `**/.env`?**')?.asks).toEqual([
    { text: 'Shall I delete `**/.env`?' },
  ])
})

test('a question of only invisible marks is not a question', () => {
  expect(answer_yes('Asks\n1. \u200b [Yes|No]')).toBeNull()
  expect(answer_yes('Asks\n1. \u2060\u2060')).toBeNull()
  expect(answer_yes('Asks\n1. Send it? [\u200b|No]')).toBeNull()
  expect(answer_yes('Asks\n1. Send it? [Yes|No]')).toEqual({
    lead: '',
    asks: [{ text: 'Send it?', choices: ['Yes', 'No'] }],
  })
})
