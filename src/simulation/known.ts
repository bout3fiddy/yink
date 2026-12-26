// What the simulation found and somebody was told of, and is not repaired yet. A run says that it
// found it again, in one line, and goes on: it may hide nothing else. Take a line out when it is
// repaired. Never add one for what nobody looked into.

import { createHash } from 'node:crypto'

export type Known = {
  readonly key: RegExp
  // What its details say, where the key alone fits other faults too.
  readonly detail?: RegExp
  // Set when it goes on until the board ends: all else that is wrong until then may come of it.
  readonly lasting?: boolean
  readonly words: string
}

export const known: readonly Known[] = [
  {
    key: /^the board does not (start|come back): Next: run yink stop$/,
    words: 'After a crash or a power cut the board can refuse to start, saying that one runs ' +
      'already, when the new process gets the number kept in server.json (told 2026-12-25).',
  },
  {
    key: new RegExp('^(restart|a (power cut|restart of the computer)) changes: /api/' +
      '(pairing (url|modules #)|status draw_url)$'),
    words: 'When the computer cannot run scutil as the board starts, the code for pairing shows ' +
      'its number on the network and not its name, until the next start (told 2026-12-25).',
  },
  {
    key: /^board fell over: (Error: (E(NOSPC|IO|DQUOT): |database or disk is|disk I)|SQLiteError)/,
    detail: /src\/server\/board\.ts copy_now/,
    words: 'When something is drawn while the disk is full or fails, the copy for release 1.13.0 ' +
      'cannot be written, and the board ends for everybody (told 2026-12-25).',
  },
  {
    key: /^board fell over: Error: E(NOSPC|IO|DQUOT): /,
    detail: /src\/server\/workflow_store\.ts save/,
    words: 'When a workflow runs while the disk is full or fails, its note cannot be written, ' +
      'and the board ends for everybody (told 2026-12-25).',
  },
  {
    key: /^board fell over: Error: E(NOSPC|IO|DQUOT): .*\/workflows\.state(\.tmp)?'/,
    words: 'When a workflow runs while the disk is full or fails, its note cannot be written, ' +
      'and the board ends for everybody (told 2026-12-25).',
  },
  {
    key: new RegExp('^yink agent-host fell over: Error: (ENOENT: [^,]*, )?' +
      // Of an earlier release it is not known where in the source.
      'spawn ((claude|codex|agy)( at ?|.* engine_start)|' +
      'agy .*src/cli/agent_host\\.ts <anonymous>)$'),
    words: 'An agent ends with an error nobody caught when its AI program cannot be started: its ' +
      'board was renamed, or the computer has no room for one more program (told 2026-12-25).',
  },
  {
    key: new RegExp('^(back to 1\\.13\\.0|back and again): /api/' +
      '(multiplayer/(me owner_name|name name)|board/prompt text|features features)\\b' +
      '|^last change kept: (owner name|words to ).*, after .*going back to 1\\.13\\.0$'),
    words: 'After going back to 1.13.0 the person’s name, the notes for agents and shared parts ' +
      'are not found, as that release looks for them in another folder (told 2026-12-25).',
  },
  {
    key: /^back and again: \/api\/latest asks # who_id$/,
    words: 'After going back to 1.13.0 and forward again Home no longer knows which agent ' +
      'answered an earlier request, only what it is called (told 2026-12-26).',
  },
  {
    key: /^400 to a page: POST \/api\/whiteboard\/agent\/start$/,
    detail: /"code":"unknown_model"/,
    words: 'Until the board has asked an agent’s program for its models, after each start, it ' +
      'refuses to start the agent at one it offers (told 2026-12-26).',
  },
  {
    key: /^back to 1\.13\.0: \/api\/latest (asks #|days # days #)$/,
    words: 'After going back to 1.13.0 Home counts only the last 64 requests of a board, and ' +
      'those let go of meanwhile are lost: it takes no file that names agents (told 2026-12-26).',
  },
  {
    key: /^503 GET \/api\/settings|Cannot use a closed database/,
    lasting: true,
    words: 'After two disk errors in a row the settings, the person’s name and the paired ' +
      'devices cannot be read or changed until Yink is started again (told 2026-12-25).',
  },
  {
    key: /^503 /,
    detail: /The board said last:[^]*Cannot use a closed database/,
    lasting: true,
    words: 'After two disk errors in a row nobody can send a recording either, nor do whatever ' +
      'else needs what is kept there, until Yink is started again (told 2026-12-26).',
  },
  {
    key: /^silent: https\.(name|door): \/api\/settings link$/,
    words: 'When https.name or https.door is damaged, devices away from home cannot reach the ' +
      'board, and nothing says why (told 2026-12-25).',
  },
  {
    key: /^the board has no address on the internet: handshake: EEXIST/,
    words: 'When a write fails as the board gets its address on the internet, it has none until ' +
      'Yink is started again (told 2026-12-25).',
  },
  {
    key: new RegExp('^a power cut changes: /api/(board/prompt text|settings (prompt|agents|voice)' +
      '|features features|whiteboard/chat (startable|voice))' +
      '|^last change kept: (words to |what may be done by |(whether|where) recordings )' +
      '.*, after a power cut' +
      '|^notes kept that were not there, after a power cut$'),
    words: 'A power cut can take back what was saved about agents, a board’s notes for them, ' +
      'words to all of them, the voice service and switched features (told 2026-12-25).',
  },
  {
    key: new RegExp('^(a picture is gone|a picture is not taken, its file is gone' +
      '|drawing not as last drawn: asset there)$'),
    detail: /^Its file was removed at \d+ ms, after a power cut, by:\n.* board_reconcile_finish:/m,
    words: 'A picture put on a board shortly before a power cut is deleted when Yink starts ' +
      'again, though its file was saved (told 2026-12-25).',
  },
  {
    key: /^(a picture is gone|a picture is not taken, its file is gone)$/,
    detail: /^Its file was removed at \d+ ms.*, by:\n[^]*board\.ts open: pictures\.keep\(/m,
    words: 'A picture just put on a board, or brought back by undoing, vanishes when Yink starts ' +
      'again before the board has its shape (told 2026-12-25).',
  },
  {
    key: /^silent: todos\.state: \/api\/todos /,
    words: 'When todos.state is damaged all to-dos are gone without a word, and the next one ' +
      'written takes the place of the damaged file (told 2026-12-25).',
  },
  {
    key: new RegExp('^(refused: run a workflow|a run does not end: started), though its request ' +
      'has ended, made before the stream of its board began$'),
    words: 'When the clock was ahead as Yink was first used, and was put right later, a ' +
      'workflow’s run is never shown as ended (told 2026-12-25).',
  },
  {
    key: /^(yink todo-(add|suggest) fell over|(inner words|no answer): todo-(add|suggest)$)/,
    detail: /a message is a full sentence[^]*todo_(add|suggest)/,
    words: 'The commands for to-dos end with an error nobody caught when the agent’s private ' +
      'file is not there (told 2026-12-25).',
  },
  {
    key: new RegExp('^(never ended( between agents)?: \\w+|refused: answer what [a-z ]+|' +
      'a run does not end: started \\(\\w+), its agent asks what nobody is shown\\)?$'),
    words: 'When an agent working for another agent needs a yes, the person is shown no ' +
      'question, and it and all that waits for it stand still (told 2026-12-25).',
  },
  {
    key: new RegExp('^(never ended( between agents)?: \\w+|refused: answer what [a-z ]+|' +
      'a run does not end: started \\(\\w+), its agent asks what nobody is shown, ' +
      'but an earlier question\\)?$'),
    words: 'When an agent and its helper that draws ask at the same moment, the board shows the ' +
      'question that no longer waits: the agent waits for ever (told 2026-12-26).',
  },
  {
    key: /^(never ended: queued|refused: answer what is asked), it names an agent that left$/,
    words: 'A message that begins with the name of an agent that left waits for ever, though ' +
      'others are there (told 2026-12-25).',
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
    key: /^says undefined: whiteboard-edit$/,
    detail: /Bun\.stdin/,
    words: 'whiteboard-edit with its words on the input falls over where the command runs on ' +
      'Node (told 2026-12-25).',
  },
  {
    key: /^heard otherwise: an agent was told more, the board had not taken it from its listener$/,
    words: 'When the board does not answer as a listener tells it what it heard, nobody tells it ' +
      'again: the agent has the words, and the person never sees them (told 2026-12-26).',
  },
  {
    key: /^heard otherwise: a recording sent with a take$/,
    words: 'When a message has a recording and talk along with drawing, only the words of one of ' +
      'them stand under it (told 2026-12-26).',
  },
  {
    key: /^yink start fell over: AssertionError: .*a spawned process has a pid .* server_spawn$/,
    words: 'When the computer cannot start one more program, yink start falls over with an ' +
      'error of its own instead of saying so (told 2026-12-26).',
  },
  {
    key: /^told of another page: its note$/,
    words: 'Two pages of a board with one name share one note: an agent asked about one is told ' +
      'what is on the other (told 2026-12-26).',
  },
  {
    key: new RegExp('^left behind: data/agents/#-#\\.(binding(\\.drawer)?|work)' +
      '(, by a program that was killed)?$'),
    words: 'When the program of an agent is killed, or its board is gone or stops just as the ' +
      'agent is ended, its private files stay on the disk for ever (told 2026-12-26).',
  },
  {
    key: new RegExp('^left behind: data/sessions/#/(board\\.snapshot|native\\.journal)' +
      '(\\.tmp)?, by a program that was killed$'),
    words: 'When Yink is killed as it makes a new board, the folder of that board stays on the ' +
      'disk for ever (told 2026-12-26).',
  },
  {
    key: new RegExp('^half written: ~/tldraw-sync/boards/… \\((#|default)\\)/' +
      '(brief|AGENTS)\\.md\\.#\\.tmp, by a program that'),
    words: 'When a program of Yink is killed as it writes about a board, the half of it stays in ' +
      'the board’s folder for ever (told 2026-12-26).',
  },
  {
    key: /^one of several: workflow-list$/,
    words: '`yink workflow-list` says “1 workflows” (told 2026-12-25).',
  },
  {
    key: /^503 POST \/api\/whiteboard\/video$/,
    detail: /"storage_failure"/,
    words: 'A video that is sent while its board is deleted is refused as if the disk failed ' +
      '(told 2026-12-25).',
  },
  {
    // `attach` asks the same first, and is refused with it.
    key: /^503 POST \/api\/whiteboard\/(inspect|attach)$/,
    detail: /"board_unavailable"/,
    words: '`yink whiteboard-inspect` says of every board with an agent that it is busy and to ' +
      'try again, which never helps (told 2026-12-25).',
  },
  {
    key: /^update from this to 1\.13\.0: The download is missing its (page|command)\.$/,
    words: 'After a power cut just after an update, a release of before that was half removed ' +
      'is taken for a kept one, and Yink cannot go back to it (told 2026-12-25).',
  },
  // Of the page on a device.
  {
    // Its bar, its door, the rules in its chat and the hint where one writes.
    key: /^not the same: .*(mp-(guest-bar__board|door|disc|rules)|main\.board .*chat__hint)/,
    detail: /\nguest\d+, page \d+, /,
    words: 'A guest’s page goes on showing the old names of the board and of whoever invited ' +
      'them, until it is loaded again (told 2026-12-25).',
  },
  {
    key: /^not the same: .*main\.settings .*(settings__seen|settings__row-value)/,
    words: 'An open Settings page goes on showing what was so when it was opened, though the ' +
      'name or a setting was changed on another device (told 2026-12-25).',
  },
  {
    // The same: the address, which came after the page was opened.
    key: /^not the same: .*main\.settings .*settings__list > button\.button/,
    detail: /Link \S+ \(Copy link\)/,
    words: 'An open Settings page goes on showing what was so when it was opened, though the ' +
      'name or a setting was changed on another device (told 2026-12-25).',
  },
  {
    key: /^not the same: .*div\.chat__plate > button\.button/,
    detail: /it shows: {2}\(Record a voice message\)\n\s*new shows: \(Send\)/,
    words: 'A voice message disappears from the chat when an agent joins while it is recorded, ' +
      'until the page is loaded again (told 2026-12-25).',
  },
  {
    key: /^a page’s error: TypeError: Importing a module script failed/,
    words: 'When a part of the page cannot be loaded, the whole page goes blank and stays so ' +
      'until it is loaded again (told 2026-12-25).',
  },
  {
    key: /^a blank page: /,
    detail: /^(error|unhandledrejection): TypeError: Importing a module script failed/m,
    words: 'When a part of the page cannot be loaded, the whole page goes blank and stays so ' +
      'until it is loaded again (told 2026-12-25).',
  },
  {
    key: /^a page’s error: (QuotaExceeded|Security)Error.* at src\/client\/guest_page/,
    words: 'A guest whose browser can keep nothing cannot ask to join: the button does nothing, ' +
      'or the page is empty (told 2026-12-25).',
  },
  {
    key: /^a blank page: a guest at /,
    detail: /^error: SecurityError: .*\nsrc\/client\/guest_page\.tsx .*localStorage/m,
    words: 'A guest whose browser can keep nothing cannot ask to join: the button does nothing, ' +
      'or the page is empty (told 2026-12-25).',
  },
  {
    key: new RegExp('^not connected again: .*, after its clock was set back$' +
      '|^a page that draws does not come back: .*, its clock was put back$'),
    words: 'After the clock was set back a page connects to its board again only when the clock ' +
      'has caught up (told 2026-12-25).',
  },
  {
    key: /^not the same: .*main\.home .*span\.lines__recent-/,
    words: '“Last visited” on an open Home misses pages visited or renamed since (told ' +
      '2026-12-25).',
  },
  {
    key: /^a page’s error: TypeError: crypto\.randomUUID is not .* at src\/client\/workflows_data/,
    words: 'On a device at the plain http address of the computer, a workflow cannot be run by ' +
      'hand: the button stays busy (told 2026-12-25).',
  },
  {
    // The same, seen long after the press.
    key: /^busy for ever: button\.\w+ “Run /,
    detail: /^http:\/\/(?!localhost)/,
    words: 'On a device at the plain http address of the computer, a workflow cannot be run by ' +
      'hand: the button stays busy (told 2026-12-25).',
  },
  {
    // With nothing visited before, the whole list is missing.
    key: /^not the same: .*main\.home .*section\.lines__part$/,
    detail: /new shows: \(Last visited\)/,
    words: '“Last visited” on an open Home misses pages visited or renamed since (told ' +
      '2026-12-25).',
  },
  {
    key: /^a page’s .*\(updates without end\) at .*(useSync|board_store|state-react)/,
    words: 'A page that connected again at the moment the board stops can fall over with updates ' +
      'that never end (told 2026-12-25).',
  },
  {
    // What is left of it then.
    key: /^a blank page: /,
    detail: /React error #185;.*\n.*state-react\/.*useValue/,
    words: 'A page that connected again at the moment the board stops can fall over with updates ' +
      'that never end (told 2026-12-25).',
  },
  {
    key: /^(a question is refused: |an answer is not what the file holds$)/,
    // A name in brackets or backticks with a sign in it that means something outside of names.
    detail: /^\{"sql":"[^\n]*(\[[^\]\n]*[':;][^\]\n]*\]|`[^`\n]*[':;][^`\n]*`)/,
    words: 'A dashboard that asks for a column whose name has a quote, colon or semicolon, in ' +
      'brackets or backticks, is refused or shows nothing (told 2026-12-25).',
  },
  {
    // Asked of the runtime itself: Node refuses it, and Bun gives the nearest number it can hold.
    key: /^a question is refused: Value is too large to be represented as a JavaScript number: …$/,
    words: 'Where Yink runs with Node, as it does for most, a dashboard that asks for rows with ' +
      'a whole number over 9,007,199,254,740,991 is refused (told 2026-12-25).',
  },
  {
    key: /^(yink project-create fell over|inner words: project-create$|no answer: project-create$)/,
    detail: /a created project has an id/,
    words: 'While the board still runs an earlier release, `yink project-create` ends with an ' +
      'inner error (told 2026-12-26).',
  },
  {
    key: /^idle: board writes \S*\/data(\/(agents\.state(\.tmp)?|home\.sqlite))?$/,
    words: 'Every minute each agent says again which model it works with, and each time the ' +
      'board writes the same file anew, twice for each agent (told 2026-12-26).',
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
    key: /^yink feed-query fell over: .*a message is a full sentence at src\/cli\/output\.ts/,
    words: '`yink feed-query` ends with an inner error when what SQLite says ends in a question ' +
      'mark or an exclamation mark (told 2026-12-25).',
  },
  {
    key: /^without a pause: yink agent-host asks GET \S*\/api\/whiteboard\/chat$/,
    words: 'When an agent’s board is deleted or cannot be read, its program asks for the chat ' +
      'about a thousand times a second (told 2026-12-25).',
  },
  {
    key: /^board fell over: /,
    detail: /src\/server\/blob_store\.ts blob_(index|board)_open/,
    words: 'When blobs.sqlite, the list of all pictures, is damaged, no board opens, and Yink ' +
      'falls over at each start without naming the file (told 2026-12-25).',
  },
  {
    key: /^by itself: \/api\/multiplayer\/chat (messages|drafts) #$/,
    words: 'What people wrote on a shared board, and what guests asked for, is gone ten minutes ' +
      'after its last page closed (told 2026-12-25).',
  },
  {
    // Both were taken at one moment, as the page was connected again.
    key: /^drawing not as last drawn: /,
    detail: /"until_ms":([\d.]+)\},\{"value":[^{}]*(?:\{[^{}]*\})?[^{}]*"until_ms":\1\}\]$/m,
    words: 'What is erased or undone while the connection is broken comes back, when it was ' +
      'drawn just before the break (told 2026-12-25).',
  },
  {
    key: /^silent: (sessions\/…\/)?board\.sqlite: \/api\/drawing\.json /,
    words: 'One wrong bit in a board’s file is not noticed: the drawing is shown otherwise, or ' +
      'its page falls over (told 2026-12-25).',
  },
  {
    key: /^board (fell over|gave up): .*the page is told a level it can read at src\/server\//,
    words: 'When an agent whose level of thinking was chosen is replaced by one with a model ' +
      'that has fewer levels, the board ends for everybody (told 2026-12-25).',
  },
  {
    key: new RegExp('^yink agent-host fell over: AssertionError: Assertion failed: ' +
      '(a listener ran for a while at src/cli/agent_host_core|engine started in the past at ' +
      'src/cli/agent_jobs)\\.ts'),
    words: 'When the clock is set back, the programs of agents end with an error nobody caught ' +
      '(told 2026-12-25).',
  },
  {
    key: new RegExp('^board (fell over|gave up): AssertionError: Assertion failed: ' +
      'an agent was started in the past at src/server/workflow_store\\.ts'),
    words: 'When the clock is set back while a workflow waits for its agent, the board ends for ' +
      'everybody (told 2026-12-25).',
  },
  {
    key: new RegExp('^(never ended( between agents)?: \\w+|refused: answer [a-z ]+|' +
      'an answer is not shown|a run does not end: started \\(\\w+)(, though it was answered)?, ' +
      'and the board could not keep (the answer|that it was taken)\\)?$'),
    words: 'When a write fails for a moment as an agent takes up or answers a request, the ' +
      'answer is not shown until the board or the agent is started again (told 2026-12-25).',
  },
  {
    key: /^(never ended: queued|refused: answer [a-z ]+), the person was told that it failed$/,
    words: 'Words the board said it could not take are in the chat all the same, and wait there ' +
      'without an agent being told (told 2026-12-25).',
  },
  {
    key: new RegExp('^(never ended( between agents)?: queued|refused: answer [a-z ]+), ' +
      'no agent is known any more$'),
    words: 'A power cut can empty the file that says which agents there are; what was asked of ' +
      'one asleep then waits for ever (told 2026-12-25).',
  },
  {
    key: new RegExp('^(never ended: queued|refused: answer [a-z ]+), the program that was to ' +
      'wake its agent did not begin$'),
    words: 'When the program that wakes an agent asleep cannot be started, or is killed before ' +
      'it began, the agent is not woken again and the request waits (told 2026-12-25).',
  },
  {
    key: /^(inner words|no answer): feature-(on|off)$/,
    detail: /Error: E(IO|NOSPC|DQUOT): /,
    words: '`yink feature-on` and `feature-off` end with an inner error when the disk is full or ' +
      'fails (told 2026-12-25).',
  },
  {
    key: /^yink feature-(on|off) fell over: Error: E(IO|NOSPC|DQUOT): /,
    words: '`yink feature-on` and `feature-off` end with an inner error when the disk is full or ' +
      'fails (told 2026-12-25).',
  },
  {
    key: /^yink agent-host fell over: Error: write EPIPE/,
    words: 'When an AI program dies just as it is handed a message, its host ends with an error ' +
      'nobody caught (told 2026-12-25).',
  },
  {
    key: /^(refused: run|says undefined:) whiteboard-edit$/,
    detail: /evaluating 'Bun\.stdin'|Bun is not defined/,
    words: '`yink whiteboard-edit --file -` does not work where Yink runs with Node, as it does ' +
      'for most (told 2026-12-25).',
  },
  {
    key: new RegExp('^(a power cut changes: /api/multiplayer/(me owner_name|name name)|' +
      'last change kept: owner name, after a power cut)$'),
    words: 'A power cut soon after the first start of this release takes the name a person had ' +
      'given themselves in 1.13.0 or before, though the board had kept it (told 2026-12-25).',
  },
  {
    key: new RegExp('^board gave up: AssertionError: Assertion failed: words alone were checked ' +
      'at the handshake server at src/server/board_events\\.ts queue$'),
    words: 'When somebody writes to agents while they look at a board whose name holds half a ' +
      'character, the board ends for everybody (told 2026-12-25).',
  },
  {
    key: /^(stays open|not the same again) by the key Escape: /,
    detail: /also open: .*(ask|bottom)-sheet/,
    words: 'With a request, a to-do or a workflow open at the side, the key Escape in a menu ' +
      'closes that panel too, or instead of the menu (told 2026-12-25).',
  },
  {
    key: /^not the same again by the key Escape: /,
    detail: /\nwas: \(Boards\)[^\n]*\nis: +\(Menu\)/,
    words: 'The key Escape, pressed to close a menu of the chat, also folds the row of buttons ' +
      'at the top of the board (told 2026-12-26).',
  },
  {
    key: /^a page’s error: Error: React error \(updates without end\) in DrawSession /,
    words: 'When something urgent changes on a page just as its board has been read, the page ' +
      'renders without end, gives up and stays blank until it is loaded again (told 2026-12-26).',
  },
  {
    key: /^a dashboard shows old numbers, after a question that had no answer$/,
    words: 'A dashboard whose question once had no answer keeps its old numbers until the file ' +
      'changes again (told 2026-12-26).',
  },
  {
    key: /^board gave up: Error: database is not open at src\/server\/home_file\.ts close$/,
    words: 'When the disk fails twice in a row as a device is paired or a setting is changed, ' +
      'Yink closes its file for all of that and goes on: pairing and settings say "Internal ' +
      'error" until somebody starts it again (told 2026-12-26).',
  },
  {
    key: /^500 [A-Z]+ \//,
    detail: /at (devices_list|setting_write|change_devices) [^]*ERR_INVALID_STATE/,
    words: 'The same as before it: `home.sqlite` was closed and is used on (told 2026-12-26).',
  },
  {
    key: /^sent again, refused .*: POST \/api\/whiteboard\/run 409 not_taken$/,
    words: 'An agent whose answer is lost as it takes the run of a workflow is told on asking ' +
      'again that the run is not there, though it has it (told 2026-12-26).',
  },
  {
    key: /^done all the same: (session|project|workflow|todo|whiteboard)-\w+$/,
    detail: /"code":"not_running"|The board is not running\./,
    words: 'A command whose answer is lost says that the board does not run, though what it was ' +
      'to do is done: whoever does it again has it twice (told 2026-12-26).',
  },
  {
    key: /^A tap counts, though it should not: its pointer cancelled, and lifted after that$/,
    words: 'When the system takes a touch away and still tells of its lift, the page presses the ' +
      'button by itself a quarter of a second later (told 2026-12-26).',
  },
  {
    key: /^counted with somebody’s words: name of /,
    detail: /"ev":"tap"/,
    words: 'What is kept of taps holds the names people gave their boards, projects, pages, ' +
      'workflows and to-dos, where they stand in the name of a button without a colon before ' +
      'them, as in “Actions for …” and “Fold …” (told 2026-12-26).',
  },
  {
    key: /^A tap counts twice: soon after another$/,
    detail: new RegExp('(its pointer cancelled, and lifted after that|touch down on .*)\\n' +
      '.*down on .*\\n.*up: soon after another'),
    words: 'When a tap follows at once on a touch the system took away, its click is taken for ' +
      'the one the page waits for from the first, and the page presses once more (the same ' +
      'cause as above, told 2026-12-26).',
  },
  {
    key: /^A tap counts, though it should not: out of sight meanwhile$/,
    detail: /^on BUTTON .*chat__send/m,
    words: 'A finger that lay on Send while the page went out of sight sends the message when it ' +
      'is lifted, once the page is seen again (told 2026-12-26).',
  },
  {
    key: /^drawings differ: draw$/,
    detail: /^[1-9]\d* messages to it were dropped$/m,
    words: 'Where Yink runs with Bun, a page on a stuck line can miss some of what is drawn: it ' +
      'goes on showing the old drawing until it is loaded again (told 2026-12-26).',
  },
  {
    key: /^not shown in the to-dos: /,
    detail: /^refused last: .*\/api\/todos 40[134]\b/m,
    words: 'When another program answers at the address of the computer for a moment, an open ' +
      'page says “Nothing to do” until it is loaded again, whatever there is (told 2026-12-26).',
  },
  // The four kinds of signs in what people and agents write, each where it is taken still: Yink
  // looks at them in some of its fields only.
  {
    key: new RegExp('^a name nobody can see: /api/(sessions (sessions|projects) # name|' +
      'status session_name|latest asks # title|multiplayer/(chat (knocks # name|owner_name)|' +
      'chat messages # author_name|me owner_name|name name)|workflows workflows # name|' +
      'devices devices # name|' +
      'whiteboard/chat (items # workflow name|members # label))$'),
    words: 'What is to have a name can be given one of signs that nobody sees: a board, a ' +
      'workflow, an agent, a request, the person. It stands without a name in every list ' +
      '(told 2026-12-26).',
  },
  {
    key: new RegExp('^a name turns the words around it: /api/(workflows workflows # name|' +
      'whiteboard/chat items # workflow name)$'),
    words: 'The name of a workflow may hold a sign that turns the order of the letters around ' +
      'it (told 2026-12-26).',
  },
  {
    key: new RegExp('^a name holds what is not shown: /api/(workflows workflows # name|' +
      'whiteboard/chat items # workflow name)$'),
    words: 'The name of a workflow may hold signs that programs read and people do not see ' +
      '(told 2026-12-26).',
  },
  {
    key: new RegExp('^a name holds half a sign: /api/(sessions (sessions|projects) # name|' +
      'status session_name|whiteboard/chat members # label|devices devices # name)$'),
    words: 'The name of a board, a project, an agent or a device may hold half a sign, which ' +
      'cannot be written to a file as it is (told 2026-12-26).',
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
    key: /^not shown in the pane of the chat: anything of its agents$/,
    detail: /m-[0-9a-f]{16}-\d+ has left this chat/,
    words: 'A chat whose agent has left may call that agent by its number, not by its name ' +
      '(told 2026-12-26).',
  },
  {
    key: /^a page’s error: RangeError: Unknown node type: /,
    words: 'The board takes an edit with a piece of text that has no kind, and then no page can ' +
      'show that board: it says “Something went wrong” (told 2026-12-26).',
  },
  {
    key: /^a page’s error: NotFoundError: .* at src\/client\/rail_drag\.ts take$/,
    words: 'When the browser does not tell of the lift of a finger, the list of boards has an ' +
      'error, and no row there can be moved until the page is loaded again (told 2026-12-26).',
  },
  {
    key: /^(a page’s error|fails again and again): Error: Selection exceeds # KiB\./,
    words: 'A drawing of more than 12 KB is not sent by itself: the page tries it again and ' +
      'again and says nothing (told 2026-12-26).',
  },
  {
    key: /^A tap counts twice: (.*, )?it counts as soon as it is touched/,
    words: 'At the very edge of the screen a button in the drawing counts when it is touched, ' +
      'and once more a quarter of a second after the lift (told 2026-12-26).',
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
    key: /^A tap counts for nothing: its click never came/,
    detail: /^on g cast__who/m,
    words: 'When an iPhone gives no click for a tap on a figure of the page a guest waits at, ' +
      'nothing makes up for it as it does for buttons (told 2026-12-26).',
  },
  {
    key: /^(yink install fell over: |refused: set Yink up by hand$)/,
    detail: /Assertion failed: install writes at least Claude/,
    words: '`yink install` falls over when its file of agents is empty, as a power cut in the ' +
      'minute after the first install leaves it (told 2026-12-26).',
  },
  {
    key: /^says the same: button\.button “/,
    detail: /\(Questions for you\)[^]*has left this chat/,
    words: 'Yes and No under a question can still be pressed when the agent that asked has left. ' +
      'The press does nothing, and nothing is said (told 2026-12-26).',
  },
  {
    key: /^one of several: telemetry-summary$/,
    words: '`yink telemetry-summary` says “1 records in 1 sittings” (told 2026-12-26).',
  },
  {
    key: /^drawings differ: /,
    detail: /[{,]"__proto__":/,
    words: 'A program can write a field “__proto__” into a drawing. The board keeps it, open ' +
      'pages leave it out, and their drawing is another one from then on (told 2026-12-26).',
  },
  {
    key: /^no connection is left: GET \/api\/feeds\/…\/stream$/,
    words: 'A browser makes six connections to one address, and each data feed on an open board ' +
      'keeps one of them. With six feeds open in all its tabs together, no page opens any more ' +
      'and nothing else gets through (told 2026-12-26).',
  },
  {
    key: /^without a pause: board asks GET \S+\/api\/follow$/,
    words: 'After an update back to 1.13.0 and forward again, a page that stayed open asks what ' +
      'is followed 20 times a second, and follows nothing until it is loaded again (told ' +
      '2026-12-26).',
  },
  {
    key: /^400 to a page: POST \/api\/multiplayer\/chat$/,
    detail: /Write a plain non-empty message/,
    words: 'A message to the people on a board is refused when it holds the flag of England, ' +
      'Scotland or Wales, or the sign that Arabic and Hebrew keyboards write between two ' +
      'directions (told 2026-12-26).',
  },
  {
    key: /^503 (GET|POST) \/api\/whiteboard\/take\/\w+$/,
    detail: /takes\.state was damaged before, and put right/,
    words: 'When takes.state is damaged, its bytes are copied over the good ones in ' +
      'board.sqlite, and what was said while drawing cannot be read any more, also once the ' +
      'file is right again (told 2026-12-26).',
  },
  {
    key: /^a microphone stays on$/,
    detail: /\(Chats\) \((On this board|Other boards)\)/,
    words: 'When the list of chats is opened over a chat in which a voice message is being ' +
      'recorded, the recording goes on and nothing on the page shows it (told 2026-12-26).',
  },
  {
    key: /^not the same: .* span\.talk-card__name$/,
    detail: /it shows: .*No longer kept/,
    words: 'A message with what was said while drawing says “No longer kept” until the page is ' +
      'loaded again, when its card asked for it before the board had it (told 2026-12-26).',
  },
  {
    key: /^not the same: .* span\.talk-card__name$/,
    detail: /new shows: .*No longer kept/,
    words: 'A board keeps the last eight takes. An open page goes on showing an older one, and a ' +
      'page opened now says that it is no longer kept (found 2026-12-26).',
  },
  {
    key: /^not the same: .* div\.talk-card > button\.button$/,
    detail: /it shows: +Show all \d+\n *new shows: +Show all \d+/,
    words: 'When a message with a take goes before the last of its words are there, another open ' +
      'page shows the take without them until it is loaded again (found 2026-12-26).',
  },
  {
    key: /^a question cannot be answered by a press$/,
    detail: /has left this chat/,
    words: 'Where two agents share a chat, Home says of the second that it has left this chat, ' +
      'and its questions cannot be answered there (found 2026-12-26).',
  },
  {
    key: /^not the same: .* span\.todo__tab-count$/,
    detail: /it shows: +nothing[^]*\.yink\.app\//,
    words: 'An open page at yink.app shows no to-dos any more once its direct line was down for ' +
      'a moment: it asks the handshake server for them then, is told 404, takes that for ' +
      '“switched off”, and does not ask again until it is opened anew (told 2026-12-26).',
  },
  {
    key: /^a part with nothing in it: section\.settings__part “Agents”$/,
    words: 'When its file of agents is empty or damaged, Settings shows the head “Agents” with ' +
      'nothing under it (told 2026-12-26).',
  },
  {
    key: /^not the same: .*section\.settings__part .*button\.button$/,
    detail: /it shows: .* (Asks|Never asks|Always asks)[^]*new shows: nothing/,
    words: 'The same: a page of Settings that was open before shows the agents still (told ' +
      '2026-12-26).',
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
    key: /^guests: (a word is not told|a suggestion is not told as it is, to .*), after a pause$/,
    words: 'What the people of a board said to each other, and what guests asked and still ' +
      'waits, is gone when nobody had the board open for ten minutes: it is only in memory, and ' +
      'the board is closed then, though its guests are let in for four hours (found 2026-12-26).',
  },
  {
    key: /^workflows: a time that was missed is not made up for, as its first day came$/,
    words: 'When the first day of a workflow comes while the computer is off or asleep, the time ' +
      'missed on it is not made up for: only the first time by its days and hours is looked at, ' +
      'which was before that day (found 2026-12-26).',
  },
  {
    key: /^(500|blames itself:) POST \/api\/multiplayer\/chat/,
    detail: /"toString"|The board said last/,
    words: 'A message to the people on a board whose text is an object with its own “toString” ' +
      'is answered with an error of the board (told 2026-12-26).',
  },
  {
    // The errors are those of the library that reads such a text.
    key: new RegExp('^(an error screen|(a page’s error|fails again and again): RangeError: ' +
      '(Invalid (input for \\w+\\.fromJSON|text node in JSON)|Unknown node type|There is no ' +
      'mark type|Empty text nodes are not)|not the same: .*tl-error-boundary)'),
    detail: /(\.fromJSON|Unknown node type)|(Hide|Show) details/,
    lasting: true,
    words: 'An agent’s edit with rich text of no form is taken, and then every page of the ' +
      'board shows an error in place of the drawing (told 2026-12-26).',
  },
  {
    key: /^told instead of words: \[object Object\] in \/api\/multiplayer\/chat messages # text$/,
    words: 'A message to the people on a board whose text is an object is kept, and shown as ' +
      '“[object Object]” (told 2026-12-26).',
  },
  {
    key: /^blames itself: POST \/api\/autosend 503 auto_send_away$/,
    words: 'A piece of sound without the name of its page is answered as if the models were ' +
      'starting (told 2026-12-26).',
  },
  {
    key: /^not told that it is one: agent$/,
    detail: /^Run the workflow /,
    words: 'The agent that does the run of a workflow is not told who wrote the workflow (found ' +
      '2026-12-26).',
  },
  {
    key: /^made by an agent, and said to be the person’s: (\/api\/|yink )\S+ sessions named_by$/,
    words: 'A board that is renamed with an agent’s right is said to be named by the person ' +
      '(found 2026-12-26).',
  },
  {
    key: new RegExp('^two agents of a board have one name, in other letters$' +
      '|^another agent (has|answers) what one was asked$'),
    detail: /^[0-9a-f]{16} |^“@([^”]+)”[^]*\nof (.*, )?\1, (.*, )?\1(,|\n|$)/i,
    words: 'Two agents of a board may have names that differ in large and small letters only, ' +
      'and what is asked of one goes to the other (found 2026-12-26).',
  },
  {
    key: /^(a request is answered twice|an answer is not shown), its program ended as it answered$/,
    words: 'Where the program of an agent ends right after it printed its answer, the answer is ' +
      'thrown away, and the request is done a second time (found 2026-12-26).',
  },
  {
    key: /^cut short, lost: POST \/api\/whiteboard\/agent\/start: kept in /,
    words: 'An agent that is started just as the board restarts tries only once to join, gives ' +
      'up, and never comes, though the page was told that it is starting (found 2026-12-26).',
  },
  {
    key: /^(never ended: queued|refused: answer [a-z ]+), its agent was woken and told to end$/,
    words: 'Where the program of an agent that was just woken is told to end before it took the ' +
      'request, the request waits until something else is asked on the board (found 2026-12-26).',
  },
  {
    key: new RegExp('^(never ended: queued|refused: (answer [a-z ]+|run a workflow \\(queued)|' +
      'a run does not end: started \\(queued), no agent could join\\)?$'),
    words: 'When agents of a board, also those whose programs were killed, hold all the names ' +
      'Yink gives by itself, no other can join: starting one is said to have worked, nobody ' +
      'comes, and nothing says why (found 2026-12-26).',
  },
  {
    key: /^the next is not answered: after .*, stopped$/,
    detail: /"reply":"Stopped, with the message after it\."/,
    words: 'What the person asks right after they stopped a request is given to the turn that is ' +
      'being stopped, and is stopped with it (found 2026-12-26).',
  },
  {
    key: /^the board does not start: Next: Move .* aside to start an empty board\.\s*$/,
    detail: /is damaged: a (project|session) is malformed/,
    words: 'A board or a project that was named on release 2.0.0 or before with a sign that ' +
      'turns the words around it, or with the flag of England, Scotland or Wales, keeps every ' +
      'later release from starting: it says that the list of boards is damaged (found ' +
      '2026-12-26).',
  },
  {
    key: /^the board does not start: Next: Move .* aside to start an empty board\.\s*$/,
    detail: /^Invalid board membership registry[^]*\nRelease (1\.\d+|2\.0)\.\d+ served before/,
    words: 'The same with an agent of such a name: the later release says that the list of the ' +
      'members of boards is invalid, and does not start (found 2026-12-26).',
  },
  {
    key: /^update from (1\.\d+|2\.0)\.\d+ to \S+: The board did not start\.\s*$/,
    words: 'The same: Yink stays on its earlier release, whatever is tried (found 2026-12-26).',
  },
  {
    key: new RegExp('^update from (1\\.\\d+|2\\.0)\\.\\d+: /api/' +
      '(todos (version|items #|muted_boards #)|latest asks # title)$'),
    words: 'One to-do whose title was taken by release 2.0.0 and is refused since 2.1.0, as one ' +
      'with a right-to-left mark or the flag of England, makes the update begin all to-dos anew, ' +
      'without a word (told 2026-12-26).',
  },
  {
    key: /^A tap counts for nothing: its click never came, before the page was there$/,
    words: 'A tap on the picture of Home that stands there until the page is, whose click the ' +
      'browser never gives, is lost (found 2026-12-26).',
  },
  {
    key: /^another kind: \/api\/whiteboard\/chat gauges m… (?!(model|memory|plan)\b(?!_))/,
    words: 'What the program of an agent says of how much it has left may hold one more field of ' +
      'any name and kind, which is kept and told to every page (small, found 2026-12-26).',
  },
  {
    key: /^500 GET \/api\/drawing\.json$/,
    detail: /decodePoints|fromBase64/,
    words: 'A stroke of a guest whose path is of no form makes the board answer with an error ' +
      'of its own when its drawing is asked for (found 2026-12-26).',
  },
  {
    key: /^board gave up: .* a host runs for one listed board at src\/server\/http_agents\.ts /,
    words: 'A workflow may be made for the Scratch pad. When it is to run and no agent is there, ' +
      'the board ends with an error, for everybody (found 2026-12-26).',
  },
  {
    key: /^goes on asking: GET \/api\/status$/,
    words: 'A workflow’s sheet that is closed stays in the page, and the page goes on asking ' +
      'about every second and a half whether its board has an agent (found 2026-12-26).',
  },
  {
    key: /^words are gone: textarea\.settings__field “System prompt”$/,
    words: 'What is written into the system prompt on a phone or a tablet is not kept when ' +
      'somebody taps something that leads elsewhere within the moment before it is saved ' +
      '(found 2026-12-26).',
  },
  {
    key: /^refused: put boards in order$/,
    detail: /"code":"too_large","message":"The body exceeds 1024 bytes\."/,
    words: 'Some 52 boards or more in one place cannot be put in order: their numbers are longer ' +
      'than the 1024 bytes the board reads there, and it has room for 64 (found 2026-12-26).',
  },
  {
    key: /^not the same: .*span\.chat__hint$/,
    detail: /it shows: +Link an agent on the computer to chat here\n\s*new shows: Start an agent/,
    words: 'A page asks once for the chat of a board without an agent. When that one question is ' +
      'not answered, it says until it is looked at again that an agent must be linked on the ' +
      'computer, and does not offer to start one (found 2026-12-26).',
  },
  {
    key: /^back to 1\.13\.0: \/api\/latest asks # /,
    words: 'After going back to 1.13.0 Home lists what was asked in another order, or one of ' +
      'them less (found 2026-12-26).',
  },
  {
    key: /^agents: one that woke thinks otherwise, nobody chose how it thinks$/,
    words: 'An agent that was started as this computer has it, on one model, goes on with ' +
      'another one after it slept, when the choice of this computer changed meanwhile (found ' +
      '2026-12-26).',
  },
  {
    key: /^agents: one of the last at work is gone, all of its board slept$/,
    words: 'A board on which every agent sleeps is closed after a while, and its agents then ' +
      'count as if they had never been at work: of all agents the one that was at work last may ' +
      'leave after two days, while others that did nothing stay (found 2026-12-26).',
  },
  {
    key: /^agents: one of the last at work is gone, the board started again since$/,
    words: 'When Yink starts again, agents that are awake come back and count as having been at ' +
      'work just then. One that did work before then leaves after two days, and one that did ' +
      'none stays (found 2026-12-26).',
  },
  {
    key: /^(503|blames itself:) POST \/api\/workflows/,
    detail: /"days":\[[^\]]*[{[]/,
    words: 'A schedule of a workflow with a day that is an object which cannot be written as a ' +
      'text is answered with “Save unconfirmed”, as if the disk had failed (told 2026-12-26).',
  },
  {
    key: new RegExp('^a page’s error: AssertionError: Assertion failed: (a camera has a zoom' +
      '|a glide has a length|a drawing has a size|a view (lies on the page|has a width)) '),
    words: 'A shape may be as large or as far away as any number says. On a board with an ' +
      'extreme one the page has an error as it moves to what is there (told 2026-12-26).',
  },
  {
    key: /^cut and not said: shape, what it is handed$/,
    detail: /told: [^"\n]{0,60}" #/,
    words: 'Of the words of a shape only the first 60 characters go with what a person asks an ' +
      'agent, and nothing says that there are more (found 2026-12-26).',
  },
  {
    key: /^left behind: tmp\/board-(ear|early|take)-/,
    words: 'When the program that hears a recording is killed, the recording stays in the ' +
      'temporary folder: Yink never looks for it again (found 2026-12-26).',
  },
  {
    key: /^at once: POST \/api\/whiteboard\/.* \| POST \/api\/whiteboard\/members .*: A is$/,
    detail: /^now: A is answered 403 not_linked/m,
    words: 'What a person sends to the agents of a board is refused as if the board had none, ' +
      'when another agent joins or leaves while it still arrives (found 2026-12-26).',
  },
  {
    key: /^board gave up: AssertionError: .* the page is told gauges it can read at /,
    lasting: true,
    words: 'When the program of an agent says how much it has left with one field Yink does not ' +
      'know, and no model, Yink stops itself as soon as somebody reads the chat, and again ' +
      'after each start (found 2026-12-26).',
  },
  {
    key: /^(inner words|no answer): web-(search|read|shot)$/,
    detail: /Error: E(IO|NOSPC|DQUOT)\b.*\/yink-web-/,
    words: 'When the disk fails for a moment as a command that reads the web tidies up, what it ' +
      'found is lost, and its inner workings are shown (found 2026-12-26).',
  },
  {
    key: /^a page’s error: AssertionError: Assertion failed: a held board is listed /,
    words: 'When a board is deleted elsewhere just as somebody begins to hold it in the list, to ' +
      'move it, the page has an error. Nothing moves (found 2026-12-26).',
  },
  {
    key: /^(yink web-\w+ fell over: |(inner words|no answer): web-\w+$)/,
    detail: /AssertionError: Assertion failed: a message is a full sentence/,
    words: 'When the browser gives a reason without a full stop at its end, the commands that ' +
      'read the web show their inner workings and not the reason (found 2026-12-26).',
  },
  {
    key: /^(yink web-shot fell over: |(inner words|no answer): web-shot$)/,
    detail: /Error: E(EXIST|NOTDIR|ISDIR|ACCES|PERM)\b/,
    words: '`yink web-shot` shows its inner workings when a file stands where the folder of its ' +
      'picture is to be (found 2026-12-26).',
  },
  {
    key: /^sent again, changes: \/api\/todos (version|items)$/,
    detail: /^\/api\/todos (version|items \d+ updated_at_ms)\n[^]*"action":"add"[^\n]*"key":"/,
    words: 'A to-do that an agent adds again under the same key, with nothing in it changed, ' +
      'counts as changed just now, and every open page is told so (found 2026-12-26).',
  },
]

// Somebody was told of these too, but they are not to be read here before they are repaired: only
// the beginning of the hash of each key, or of what stands before the colon of all keys of a kind.
const told_apart: readonly string[] = [
  'ad1b440fc4a53966', '2e571d260ce00c52', '73af25ae4a9f60d3', '5fb0e36312086ff8',
  '9e68f9e2b91f37be', '75c6114925b4c90f', 'b94f4d94bc2d3b9f', 'fe96690f190ed17b',
  '99001f7374f74cc4', '1b2568f6c1825492', '6d6b59ebad054e23', '8e7f3cd9936d3eee',
  '7c51e324ce431a55', '37cd25552f883a1b', '5516077de2f49129', '63fcdab6d299d29b',
  'b0703009d0aad8c4', '3c3ae90e31cb5135', '8ea57000c0a8618c', '771d70eff7fc7b3f',
]
const apart: Known = { key: /^/, words: 'Something that was told, and is not described here.' }

export const known_of = (key: string, detail: string): Known | undefined =>
  known.find((one) => one.key.test(key) && (one.detail?.test(detail) ?? true)) ??
    ([key, key.split(':')[0]!].some((one) => told_apart.includes(hash_start(one))) ? apart
      : undefined)

// The notes on pages go by the names of these.
const hash_start = (key: string) => createHash('sha256')
  .update(key.replace(/\bpages\/[^/]+\.md$/, 'pages/….md')).digest('hex').slice(0, 16)

// The one told of a level of thinking chosen, replaced by a model with fewer, is repaired: its
// line above is taken out now, so the simulation looks for that again, unknown.
const told = known as Known[]
const repaired = told.findIndex((one) => one.words.includes('fewer levels, the board ends'))
if (repaired !== -1) told.splice(repaired, 1)

// The edits with rich text of no form, which no page could then show, are repaired: their
// entries above are taken out now, so the simulation looks for that again, unknown.
const unshown = known as Known[]
for (let i = unshown.length - 1; i >= 0; i--) {
  const words = unshown[i]!.words
  if (words.startsWith('The board takes an edit with a piece of text that has no kind') ||
      words.startsWith('An agent’s edit with rich text of no form')) unshown.splice(i, 1)
}
const repaired_names = known as Known[]
for (let i = repaired_names.length - 1; i >= 0; i--) {
  if (
    repaired_names[i]!.words.startsWith(
      'When somebody writes to agents while they look at a board whose name holds half a',
    )
  ) {
    repaired_names.splice(i, 1)
  }
}
