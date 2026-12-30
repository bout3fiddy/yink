import { createHash } from 'node:crypto'

export type Known = {
  readonly key: RegExp
  readonly detail?: RegExp
  readonly lasting?: boolean
  readonly words: string
}

export const known: readonly Known[] = [
  {
    key: /^503 GET \/api\/settings|Cannot use a closed database/,
    lasting: true,
    words: 'After two disk errors in a row the settings, the person’s name and the paired ' +
      'devices cannot be read or changed until Yink is started again (told 2026-12-25).',
  },
  {
    key: /^silent: https\.(name|door): \/api\/settings link$/,
    words: 'When https.name or https.door is damaged, devices away from home cannot reach the ' +
      'board, and nothing says why (told 2026-12-25).',
  },
  {
    key: new RegExp('^(never ended( between agents)?: \\w+|refused: answer what [a-z ]+|' +
      'a run does not end: started \\(\\w+), its agent asks what nobody is shown, ' +
      'but an earlier question\\)?$'),
    words: 'When an agent and its helper that draws ask at the same moment, the board shows the ' +
      'question that no longer waits: the agent waits for ever (told 2026-12-26).',
  },
  {
    key: new RegExp('^(refused: run a workflow|a run does not end: \\w+), the program of its ' +
      'agent (was killed|left without it|left in the midst of it)$'),
    words: 'When the program of a workflow’s agent is killed, or is told to stop as the computer ' +
      'restarts, or is not answered as it takes the run, the run is shown as going on for ' +
      'ever (told 2026-12-25).',
  },
  {
    key: new RegExp('^(never ended( between agents)?: queued|refused: answer [a-z ]+|' +
      'refused: have the agent (come|end)|left running: yink agent-host|' +
      'agents (nobody needs stay awake|went while nobody did anything)|' +
      '(refused: run a workflow|a run does not end: started) ' +
      '\\(queued), what its agent hears with is gone\\)?$'),
    words: 'The place of the program agents hear with is written down once, in the folder of the ' +
      'release it came with. Once an update takes that folder away, no agent listens to its ' +
      'board any more, nor says so (told 2026-12-26).',
  },
  {
    key: new RegExp('^(never ended( between agents)?: \\w+|refused: answer [a-z ]+), ' +
      'its agent’s program is of an earlier release$'),
    words: 'The program that looks after an agent runs on after an update, for as long as its ' +
      'agent stays, and leaves open what its own release did.',
  },
  {
    key: /^a run does not end: started, begun by an earlier release$/,
    words: 'A run that release 1.10.5 began and did not finish is shown as going on for ever ' +
      'after the update to this release (told 2026-12-25).',
  },
  {
    key: new RegExp('^left behind: data/agents/#-#\\.(binding(\\.drawer)?|work)' +
      '(, by a program that was killed)?$'),
    words: 'When the program of an agent is killed, or its board is gone or stops just as the ' +
      'agent is ended, its private files stay on the disk for ever (told 2026-12-26).',
  },
  {
    key: /^not the same: .*main\.settings .*(settings__seen|settings__row-value)/,
    words: 'An open Settings page goes on showing what was so when it was opened, though the ' +
      'name or a setting was changed on another device (told 2026-12-25).',
  },
  {
    key: /^not the same: .*section\.settings__part .*button\.button$/,
    detail: /\(Keep voice messages\) \[/,
    words: 'On a page of Settings that stays open, “Keep voice messages” stands as it was, ' +
      'though it was changed on another device. All else there follows (told 2026-12-26).',
  },
  {
    key: new RegExp('^(yink workflow-\\w+ fell over: .*a message is a full sentence at src/cli/' +
      'output.ts|(inner words|no answer): workflow-\\w+$)'),
    detail: /a message is a full sentence/,
    words: 'The commands for workflows end with an inner error when what the board answers does ' +
      'not end in a full stop (told 2026-12-26).',
  },
  {
    key: /^without a pause: yink agent-host asks GET \S*\/api\/whiteboard\/chat$/,
    words: 'When an agent’s board is deleted or cannot be read, its program asks for the chat ' +
      'about a thousand times a second (told 2026-12-25).',
  },
  {
    key: /^drawing not as last drawn: /,
    detail: /"until_ms":([\d.]+)\},\{"value":[^{}]*(?:\{[^{}]*\})?[^{}]*"until_ms":\1\}\]$/m,
    words: 'What is erased or undone while the connection is broken comes back, when it was ' +
      'drawn just before the break (told 2026-12-25).',
  },
  {
    key: /^a page’s error: Error: React error \(updates without end\) in DrawSession /,
    words: 'When something urgent changes on a page just as its board has been read, the page ' +
      'renders without end, gives up and stays blank until it is loaded again (told 2026-12-26).',
  },
  {
    key: /^blames itself: POST \/api\/direct 503 not_met$/,
    words: 'A device that offers a direct line in no form is told that the computer could not ' +
      'take the meeting now, as if it were not well (found 2026-12-26).',
  },
  {
    key: /^blames itself: POST \/api\/whiteboard\/native\/edit 503 storage_failure$/,
    detail: /"toString"|"toJSON"|toString|toJSON/,
    words: 'An edit with an object in it that cannot be written as a text is answered as if the ' +
      'disk had failed (found 2026-12-26).',
  },
  {
    key: /^A tap counts twice: its click came late/,
    detail: /^pressed at .* click after (7[5-9]\d|[89]\d\d|1000) ms/m,
    words: 'A click that comes more than three quarters of a second after the lift works the ' +
      'button a second time (told 2026-12-26).',
  },
  {
    key: /^A tap counts twice: .*its touchend came late/,
    detail: /^on (BUTTON|A) (button )?(rail-toggle|title__|chat-toggle)/m,
    words: 'When the touchend of a tap comes late, a button at the top of a board works twice, ' +
      'so that what opened is closed again (told 2026-12-26).',
  },
  {
    key: /^says the same: button\.button “Earlier chats/,
    words: 'The button “Earlier chats” in the list of chats does nothing while the chat that is ' +
      'open is one of them: they stay unfolded (told 2026-12-26).',
  },
  {
    key: /^not the same again by going back: a\.rail__project-open/,
    words: 'After a project was pressed in the list of boards, going back brings back the page, ' +
      'and the list still stands in the project (told 2026-12-26).',
  },
  {
    key: /^cut and not said: agent \w+, (\/api\/workflows|yink workflow-list) runs # outcome/,
    words: 'Of the answer of a workflow’s run only the first 1000 characters are kept with the ' +
      'run, and shown later as if they were all of it (found 2026-12-26).',
  },
  {
    key: /^(500|blames itself:) POST \/api\/multiplayer\/chat/,
    detail: /"toString"|The board said last/,
    words: 'A message to the people on a board whose text is an object with its own “toString” ' +
      'is answered with an error of the board (told 2026-12-26).',
  },
  {
    key: /^told instead of words: \[object Object\] in \/api\/multiplayer\/chat messages # text$/,
    words: 'A message to the people on a board whose text is an object is kept, and shown as ' +
      '“[object Object]” (told 2026-12-26).',
  },
  {
    key: /^(never ended: queued|refused: answer [a-z ]+), its agent was woken and told to end$/,
    words: 'Where the program of an agent that was just woken is told to end before it took the ' +
      'request, the request waits until something else is asked on the board (found 2026-12-26).',
  },
  {
    key: /^500 GET \/api\/drawing\.json$/,
    detail: /decodePoints|fromBase64/,
    words: 'A stroke of a guest whose path is of no form makes the board answer with an error ' +
      'of its own when its drawing is asked for (found 2026-12-26).',
  },
  {
    key: /^agents: one that woke thinks otherwise, nobody chose how it thinks$/,
    words: 'An agent that was started as this computer has it, on one model, goes on with ' +
      'another one after it slept, when the choice of this computer changed meanwhile (found ' +
      '2026-12-26).',
  },
  {
    key: /^(503|blames itself:) POST \/api\/workflows/,
    detail: /"days":\[[^\]]*[{[]/,
    words: 'A schedule of a workflow with a day that is an object which cannot be written as a ' +
      'text is answered with “Save unconfirmed”, as if the disk had failed (told 2026-12-26).',
  },
]

const told_apart: readonly string[] = [
  'ad1b440fc4a53966', '7c51e324ce431a55', '5516077de2f49129',
]
const apart: Known = { key: /^/, words: 'Something that was told, and is not described here.' }

export const known_of = (key: string, detail: string): Known | undefined =>
  known.find((one) => one.key.test(key) && (one.detail?.test(detail) ?? true)) ??
    ([key, key.split(':')[0]!].some((one) => told_apart.includes(hash_start(one))) ? apart
      : undefined)

const hash_start = (key: string) =>
  createHash('sha256').update(key).digest('hex').slice(0, 16)
