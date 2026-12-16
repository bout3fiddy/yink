// The documentation's system diagrams. Each says only what the code does; change one with the
// code it draws. Coordinates are on a canvas 960 units wide (diagram.ts).
import type { Arrow, Card, Diagram, Role, Zone } from './diagram'

const card = (
  id: string,
  role: Role,
  [x, y, w, h]: [number, number, number, number],
  title: string,
  body: string,
): Card => ({ id, role, x, y, w, h, title, body })

const zone = (label: string, [x, y, w, h]: number[], cards: Card[]): Zone => ({
  label,
  x: x!,
  y: y!,
  w: w!,
  h: h!,
  cards,
})

type Path = Arrow['path']

const arrow = (
  from: string,
  to: string,
  says: string,
  role: Role,
  path: Path,
  at: [number, number],
  both = false,
): Arrow => ({ from, to, says, role, path, at, both })

const overview: Diagram = {
  title: 'One computer runs the board',
  sub: 'screens and agents are both its clients',
  height: 480,
  zones: [
    zone('Your devices', [0, 0, 204, 480], [
      card('draw', 'device', [12, 70, 180, 110], 'Draw page',
        'Tablet or phone: the canvas, chat, living sketches, pen and voice.'),
      card('stage', 'device', [12, 270, 180, 122], 'Stage',
        'Local read-only view. Renders snapshots on demand; closes after 2 min idle.'),
    ]),
    zone('Your computer', [256, 0, 484, 480], [
      card('server', 'board', [272, 70, 200, 110], 'Board server',
        'One process. Sync rooms, journals, chat, to-dos and guests; closes idle boards.'),
      card('data', 'store', [272, 355, 200, 110], 'Data folder',
        'Snapshots, journals, chat, pictures and videos, replaced atomically.'),
      card('host', 'board', [540, 70, 180, 110], 'Agent host',
        'One per started agent, with optional drawer and idle notes.'),
      card('agent', 'agent', [540, 215, 180, 110], 'Your agent',
        'Your own sign-in, working in the folder you chose.'),
      card('ear', 'agent', [540, 355, 180, 110], 'Transcription',
        'Shared daemon: local Whisper or hosted API, plus transcript cleanup.'),
    ]),
    zone('Elsewhere', [760, 0, 200, 480], [
      card('handshake', 'cloud', [772, 70, 176, 144], 'Handshake & Names',
        'Cloudflare Workers: app files, pairing, and signaling at home and away.'),
      card('provider', 'agent', [772, 232, 176, 110], 'Model provider',
        'Anthropic, OpenAI or Google receives what the agent reads.'),
    ]),
  ],
  arrows: [
    arrow('draw', 'server', 'sync', 'device', [[192, 125], [272, 125]], [232, 112], true),
    arrow('stage', 'server', 'sync', 'device',
      [[192, 325], [232, 325], [232, 155], [272, 155]], [232, 240], true),
    arrow('server', 'host', 'requests', 'board', [[472, 125], [540, 125]], [506, 112], true),
    arrow('host', 'agent', 'stdio', 'agent', [[630, 180], [630, 215]], [662, 197], true),
    arrow('agent', 'server', 'CLI edits', 'agent',
      [[540, 270], [440, 270], [440, 180]], [490, 257]),
    arrow('server', 'data', 'save', 'store', [[340, 180], [340, 355]], [340, 268]),
    arrow('host', 'ear', 'transcribe', 'agent',
      [[720, 155], [735, 155], [735, 410], [720, 410]], [737, 197]),
    arrow('agent', 'provider', 'API', 'agent', [[720, 282], [772, 282]], [746, 268], true),
    arrow('server', 'handshake', 'handshake', 'cloud',
      [[372, 70], [372, 42], [860, 42], [860, 70]], [620, 42]),
  ],
  foot: 'Restart the board → screens reconnect, and each listener is sent its unfinished ' +
    'requests again.',
}

const requests: Diagram = {
  title: 'From a sketch to an answer',
  sub: 'saved before it is acknowledged, claimed by one agent',
  height: 390,
  zones: [
    zone('Device', [0, 0, 232, 390], [
      card('send', 'device', [12, 40, 208, 118], 'Draw and send',
        'Words, voice, pen or lasso takes, selections, up to 10 pictures and a video.'),
      card('chat', 'device', [12, 250, 208, 118], 'Chat',
        'Long-polls the board and shows the agent’s status, then its answer.'),
    ]),
    zone('Board server', [262, 0, 420, 390], [
      card('journal', 'store', [276, 40, 180, 118], 'events.state',
        'The request is on disk before the receipt is sent.'),
      card('claim', 'board', [522, 40, 146, 118], 'Claim',
        '@Name picks the agent. Otherwise a free one.'),
    ]),
    zone('Agent', [716, 0, 244, 390], [
      card('listener', 'board', [730, 40, 218, 118], 'Listener & host',
        'Receives one JSON frame, transcribes speech, pre-hydrates takes, routes direct.'),
      card('work', 'agent', [730, 250, 218, 118], 'Agent',
        'Marks shapes in hand, edits the drawing (or delegates to drawer), writes the answer.'),
    ]),
  ],
  arrows: [
    arrow('send', 'journal', 'POST', 'device', [[220, 99], [276, 99]], [248, 86]),
    arrow('journal', 'claim', 'queued', 'store', [[456, 99], [522, 99]], [489, 86]),
    arrow('claim', 'listener', 'WS', 'board', [[668, 99], [730, 99]], [699, 86]),
    arrow('listener', 'work', 'turn', 'agent', [[839, 158], [839, 250]], [866, 204]),
    arrow('work', 'journal', 'ack: working → updated', 'agent',
      [[730, 309], [366, 309], [366, 158]], [545, 309]),
    arrow('journal', 'chat', 'long poll', 'device',
      [[276, 135], [248, 135], [248, 309], [220, 309]], [248, 220]),
  ],
  foot: 'Connection lost → the listener reconnects and gets its unfinished requests again. A ' +
    'resend with the same key returns the same receipt.',
}

const edits: Diagram = {
  title: 'An agent changes the drawing',
  sub: 'checked against what it read, journaled, undoable in one step',
  height: 420,
  zones: [
    zone('Agent', [0, 0, 232, 420], [
      card('scene', 'agent', [12, 40, 208, 110], 'whiteboard-scene',
        'Reads records, a SHA-256 hash for each, and base_sequence.'),
      card('edit', 'agent', [12, 215, 208, 110], 'whiteboard-edit',
        'Adds, updates, deletes, pages, view_controls and meta.sketch.'),
    ]),
    zone('Board server', [262, 0, 440, 420], [
      card('check', 'board', [280, 215, 186, 110], 'Check',
        'One write at a time per board. One conflict refuses the whole edit.'),
      card('journal', 'store', [510, 40, 178, 110], 'native.journal',
        'The intent is saved with the records before and after.'),
      card('room', 'board', [510, 215, 178, 110], 'Sync room',
        'Applies it in one store update.'),
    ]),
    zone('Screens', [732, 0, 228, 420], [
      card('screens', 'device', [744, 215, 204, 110], 'Every device',
        'Draws the change. Undo names the revision to take back.'),
    ]),
  ],
  arrows: [
    arrow('scene', 'edit', 'hashes', 'agent', [[116, 150], [116, 215]], [146, 182]),
    arrow('edit', 'check', 'JSON', 'agent', [[220, 270], [280, 270]], [247, 257]),
    arrow('check', 'journal', '1. record', 'store',
      [[373, 215], [373, 95], [510, 95]], [420, 95]),
    arrow('journal', 'room', '2. apply', 'board', [[599, 150], [599, 215]], [635, 182]),
    arrow('room', 'screens', '3. push', 'board', [[688, 270], [744, 270]], [717, 257]),
    arrow('screens', 'check', 'undo, redo', 'device',
      [[846, 325], [846, 375], [373, 375], [373, 325]], [610, 375]),
  ],
  foot: 'Stale hash → exit 5, nothing written. Crash mid-edit → on the next start the pending ' +
    'revision counts only if the drawing shows it.',
}

const storage: Diagram = {
  title: 'A save that survives a crash',
  sub: 'write aside, flush, rename, and verify on every read',
  height: 420,
  zones: [
    zone('What changes', [0, 0, 232, 420], [
      card('pen', 'device', [12, 40, 208, 100], 'Drawing',
        'Saved 1 s after changes pause, and 5 s at most.'),
      card('chat', 'board', [12, 175, 208, 100], 'Chat and requests',
        'Written before a receipt is returned.'),
    ]),
    zone('Atomic write', [262, 0, 420, 420], [
      card('temp', 'store', [276, 40, 176, 100], '1. New file',
        'Write a .tmp beside the old one and fsync it.'),
      card('rename', 'store', [492, 40, 176, 100], '2. Rename',
        'Rename it over the old file and fsync the folder.'),
      card('envelope', 'store', [276, 175, 392, 100], 'Envelope',
        'One header line with the kind, size and wyhash checksum. Checked on every read.'),
    ]),
    zone('data/ &amp; sessions/&lt;id&gt;/', [716, 0, 244, 420], [
      card('snapshot', 'board', [730, 40, 218, 76], 'board.snapshot', 'The drawing.'),
      card('revisions', 'board', [730, 132, 218, 76], 'native.journal', 'Agent revisions.'),
      card('events', 'board', [730, 224, 218, 76], 'events, asks, takes',
        'Chat, archived asks, takes.'),
      card('media', 'board', [730, 316, 218, 90], 'pictures/ videos/',
        'Raw bytes named by their SHA-256.'),
    ]),
  ],
  arrows: [
    arrow('pen', 'temp', 'save', 'device', [[220, 90], [276, 90]], [248, 77]),
    arrow('chat', 'temp', 'save', 'board',
      [[220, 225], [248, 225], [248, 115], [276, 115]], [248, 170]),
    arrow('temp', 'rename', '', 'store', [[452, 90], [492, 90]], [472, 77]),
    arrow('rename', 'snapshot', 'in place', 'store', [[668, 78], [730, 78]], [699, 65]),
  ],
  foot: 'Crash at any point → the old file or the new one. A damaged snapshot or journal stops ' +
    'the start: the board never starts empty over your work.',
}

const access: Diagram = {
  title: 'How a device reaches your computer',
  sub: 'one HTTPS address everywhere, then a direct peer-to-peer connection',
  height: 440,
  zones: [
    zone('Paired devices', [0, 0, 232, 440], [
      card('home', 'device', [12, 40, 208, 100], 'On your network',
        'Opens the handshake server URL; WebRTC connects over local Wi-Fi.'),
      card('away', 'device', [12, 290, 208, 100], 'Anywhere',
        'Same URL and Home Screen icon; WebRTC connects across the internet.'),
    ]),
    zone('Cloudflare', [340, 0, 250, 440], [
      card('names', 'cloud', [354, 40, 222, 110], 'Names',
        'Issues your computer’s identity and handshake address. No certificates.'),
      card('handshake', 'cloud', [354, 280, 222, 120], 'Handshake server',
        'Serves verified app builds and relays WebRTC signaling. Otherwise 404.'),
    ]),
    zone('Your computer', [716, 0, 244, 440], [
      card('board', 'board', [730, 165, 218, 110], 'Board server',
        'Checks the device token and the origin of every write, direct or not.'),
    ]),
  ],
  arrows: [
    arrow('home', 'handshake', 'HTTPS', 'device',
      [[220, 112], [258, 112], [258, 315], [354, 315]], [258, 224]),
    arrow('home', 'board', 'WebRTC, LAN', 'device',
      [[220, 78], [312, 78], [312, 214], [730, 214]], [480, 214], true),
    arrow('away', 'handshake', 'HTTPS', 'device', [[220, 345], [354, 345]], [286, 332]),
    arrow('board', 'names', 'identity once', 'cloud',
      [[839, 165], [839, 95], [576, 95]], [653, 95]),
    arrow('board', 'handshake', 'one outbound wss', 'cloud',
      [[839, 275], [839, 340], [576, 340]], [705, 340]),
    arrow('away', 'board', 'WebRTC, direct', 'device',
      [[116, 390], [116, 420], [900, 420], [900, 275]], [480, 420], true),
  ],
  foot: 'Board data flows directly between browser and computer, encrypted. Cloudflare never ' +
    'sees it. If direct fails, the board tells you why.',
}

const scripts: Diagram = {
  title: 'A drawing that answers back',
  sub: 'started by a touch, run with no network and no page',
  height: 390,
  zones: [
    zone('Board page', [0, 0, 216, 390], [
      card('shape', 'device', [12, 120, 192, 144], 'Living sketch or script',
        'Starts on tap or drag. Living sketches scope to roles and live gathered marks; never ' +
          'auto-run on reload.'),
    ]),
    zone('Sandboxed frame', [314, 0, 256, 390], [
      card('worker', 'agent', [326, 120, 232, 144], 'Worker',
        'No network, page or storage: iframe sandbox="allow-scripts" with default-src ’none’.'),
    ]),
    zone('What it can do', [648, 0, 312, 390], [
      card('screen', 'device', [662, 40, 284, 124], 'On this screen',
        'Living sketches: paths, pose, label, tones. Legacy scripts also hide, show, grab, ' +
          'and move view.'),
      card('shared', 'board', [662, 222, 284, 136], 'The shared drawing',
        'Living sketches pause for Apply move, then POST /api/sketches (hash check, undoable). ' +
          'Legacy scripts rate-limit edits.'),
    ]),
  ],
  arrows: [
    arrow('shape', 'worker', 'scene, taps, drags', 'device',
      [[204, 192], [326, 192]], [265, 178]),
    arrow('worker', 'screen', 'local calls', 'agent',
      [[558, 170], [610, 170], [610, 102], [662, 102]], [610, 136]),
    arrow('worker', 'shared', 'moves / edits', 'board',
      [[558, 212], [610, 212], [610, 290], [662, 290]], [610, 251]),
  ],
  foot: 'Living sketches stop after 15 min, on tab hide, or on empty paper. Stopping destroys ' +
    'the iframe and clears all overlays, poses and tones.',
}

const trust: Diagram = {
  title: 'Who may reach what',
  sub: 'each layer checks again',
  height: 460,
  zones: [
    zone('Visitors', [0, 0, 232, 460], [
      card('stranger', 'device', [12, 38, 208, 92], 'Unpaired visitor',
        'No cookie and no pairing code. Sees no board data.'),
      card('paired', 'device', [12, 174, 208, 104], 'Paired device',
        'Unique 256-bit token in an HttpOnly cookie. Direct WebRTC to board.'),
      card('guest', 'device', [12, 326, 208, 104], 'Invited guest',
        'One-time invite + Knock-to-Admit. One board only; asks wait for approval.'),
    ]),
    zone('Cloudflare', [340, 0, 250, 460], [
      card('handshake', 'cloud', [354, 38, 222, 120], 'Handshake server',
        'Admits paired cookies or live codes. Serves verified app builds. No board data.'),
      card('names', 'cloud', [354, 226, 222, 108], 'Names',
        'Holds your computer’s identity and handshake address. Never board data.'),
    ]),
    zone('Your computer', [716, 0, 244, 460], [
      card('server', 'board', [730, 38, 216, 126], 'Board server',
        'Checks device/guest cookies, origin, and board-scoped guest gate.'),
      card('agent', 'agent', [730, 206, 216, 102], 'An agent',
        'Reaches one board (and its to-dos) with the key made for it.'),
      card('keys', 'store', [730, 342, 216, 92], 'Secrets',
        'Keys and token digests (0600), readable by you alone.'),
    ]),
  ],
  arrows: [
    arrow('handshake', 'stranger', '404', 'cloud', [[354, 84], [220, 84]], [287, 71]),
    arrow('paired', 'handshake', 'signaling', 'device',
      [[220, 210], [286, 210], [286, 126], [354, 126]], [286, 168]),
    arrow('paired', 'server', 'WebRTC', 'device',
      [[220, 254], [306, 254], [306, 184], [698, 184], [698, 150], [730, 150]], [480, 184], true),
    arrow('guest', 'server', 'guest gate', 'device',
      [[220, 378], [674, 378], [674, 128], [730, 128]], [460, 378], true),
    arrow('server', 'handshake', 'one outbound wss', 'cloud', [[730, 84], [576, 84]], [653, 71]),
    arrow('server', 'names', 'identity once', 'cloud',
      [[730, 106], [632, 106], [632, 280], [576, 280]], [632, 232]),
    arrow('agent', 'server', 'binding', 'agent', [[838, 206], [838, 164]], [875, 185]),
  ],
  foot: 'The board checks every request again, including those on a direct WebRTC line; guests ' +
    'never reach settings, other boards or agents directly.',
}

const pairing: Diagram = {
  title: 'One code, one token per device',
  sub: 'the computer keeps only a digest of what it hands out',
  height: 380,
  zones: [
    zone('Your computer', [0, 0, 260, 380], [
      card('code', 'board', [14, 40, 232, 110], 'A code',
        'pair mints 128 random bits. Ten minutes, three devices, four codes at once.'),
      card('registry', 'store', [14, 250, 232, 110], 'devices.registry',
        'Only the SHA-256 of each token, for at most 32 devices.'),
    ]),
    zone('Board server', [350, 0, 260, 380], [
      card('gate', 'board', [364, 160, 232, 110], 'Pairing endpoint',
        'Exchanges a valid code for a unique device token.'),
    ]),
    zone('Your device', [700, 0, 260, 380], [
      card('qr', 'device', [714, 40, 232, 110], 'The code, scanned',
        'A QR code or a link, with the code in its address.'),
      card('cookie', 'device', [714, 250, 232, 110], 'The cookie',
        '256 random bits. HttpOnly, SameSite=Lax, Secure over HTTPS.'),
    ]),
  ],
  arrows: [
    arrow('code', 'qr', 'shown', 'board', [[246, 95], [714, 95]], [480, 82]),
    arrow('qr', 'gate', 'code', 'device', [[830, 150], [830, 190], [596, 190]], [713, 190]),
    arrow('gate', 'cookie', 'token', 'board', [[596, 245], [830, 245], [830, 250]], [713, 245]),
    arrow('gate', 'registry', 'digest', 'board',
      [[364, 270], [305, 270], [305, 305], [246, 305]], [305, 288]),
  ],
  foot: 'Lose a device → run unpair: every digest and code is wiped and open connections ' +
    'close. One device can be forgotten in Settings.',
}

const handshake: Diagram = {
  title: 'What it admits, serves and carries',
  sub: 'it carries no board data, and the visitor never receives a page the computer served',
  height: 430,
  zones: [
    zone('Visitor', [0, 0, 176, 430], [
      card('browser', 'device', [12, 60, 152, 110], 'A browser',
        'A paired cookie, or a live code.'),
      card('stranger', 'device', [12, 270, 152, 100], 'Unpaired visitor',
        'No cookie or code.'),
    ]),
    zone('Handshake server', [216, 0, 330, 430], [
      card('worker', 'cloud', [230, 40, 302, 100], 'Worker',
        'Rejects requests without a cookie or pairing code before waking anything.'),
      card('handshakeobj', 'cloud', [230, 190, 302, 110], 'The handshake server',
        'One per computer. Checks cookie, code and origin; sets cookies; carries the handshake.'),
    ]),
    zone('Builds', [586, 0, 170, 430], [
      card('release', 'cloud', [598, 60, 146, 110], 'Release “app”',
        'A pack for each build, from every push to main.'),
      card('keep', 'store', [598, 230, 146, 110], 'Checked copy',
        'Kept only if its files match the app id. 90 days.'),
    ]),
    zone('Your computer', [796, 0, 164, 430], [
      card('mac', 'board', [808, 190, 140, 110], 'Board server',
        'Names its build. Answers the handshake.'),
    ]),
  ],
  arrows: [
    arrow('browser', 'worker', 'HTTPS', 'device', [[164, 90], [230, 90]], [197, 77]),
    arrow('worker', 'stranger', '404', 'cloud',
      [[230, 125], [196, 125], [196, 320], [164, 320]], [196, 230]),
    arrow('worker', 'handshakeobj', 'admitted', 'cloud', [[381, 140], [381, 190]], [420, 165]),
    arrow('handshakeobj', 'release', 'fetch', 'cloud',
      [[532, 205], [565, 205], [565, 115], [598, 115]], [565, 160]),
    arrow('handshakeobj', 'keep', 'keep', 'cloud', [[532, 275], [598, 275]], [565, 262]),
    arrow('mac', 'handshakeobj', 'one outbound wss', 'board',
      [[878, 300], [878, 395], [381, 395], [381, 300]], [630, 395], true),
  ],
  foot: 'Computer offline → paired devices get 503, strangers still 404. Board data goes ' +
    'straight between page and computer, never here.',
}

const agents: Diagram = {
  title: 'A binding, a listener and a program',
  sub: 'each agent holds a key for one board and nothing else',
  height: 484,
  zones: [
    zone('Board server', [0, 0, 250, 484], [
      card('request', 'store', [14, 40, 222, 110], 'The request',
        'Saved in events.state before its receipt is sent.'),
      card('members', 'board', [14, 320, 222, 120], 'Members',
        'A key for each agent, made for one board and one member.'),
    ]),
    zone('Agent host', [310, 0, 310, 484], [
      card('listener', 'board', [324, 40, 282, 92], 'Listener & folder',
        'Transcribes speech, pre-hydrates takes, refreshes brief.md and AGENTS.md.'),
      card('progress', 'agent', [324, 146, 282, 92], 'Direct delivery',
        'Sends every message to the agent, reports steps, and wakes it on arrival.'),
      card('drawer', 'agent', [324, 252, 282, 92], 'Drawer & idle notes',
        'Optional drawer for delegated work (+ spares) and notes model while idle.'),
      card('ask', 'board', [324, 358, 282, 86], 'Allow or Deny',
        'Shown on the board when a step needs approval.'),
    ]),
    zone('Agent program', [680, 0, 280, 484], [
      card('program', 'agent', [694, 40, 252, 110], 'Claude, Codex or Antigravity',
        'Your own sign-in, working in the board’s folder or linked code.'),
      card('cli', 'agent', [694, 320, 252, 120], 'The CLI',
        'The same commands any agent uses. Each call carries its key.'),
    ]),
  ],
  arrows: [
    arrow('request', 'listener', 'request', 'board', [[236, 86], [324, 86]], [280, 73]),
    arrow('listener', 'program', 'turn', 'board', [[606, 86], [694, 86]], [650, 73]),
    arrow('program', 'cli', 'runs', 'agent', [[820, 150], [820, 320]], [850, 235]),
    arrow('cli', 'members', 'key', 'agent',
      [[820, 440], [820, 466], [125, 466], [125, 440]], [460, 466]),
  ],
  foot: 'Revoke or replace a member → its key stops working at once. Idle agents hibernate ' +
    '(yellow moon) after 30 min and retire after 48 hours; End or board deletion ends one at once.',
}

const workflows: Diagram = {
  title: 'A workflow runs once and reports back',
  sub: 'written down before it is queued, ended with its request',
  height: 420,
  zones: [
    zone('Device', [0, 0, 232, 420], [
      card('play', 'device', [12, 40, 208, 118], 'Play or schedule',
        'Play on the Workflows tab, an agent’s workflow-play, or the schedule’s clock.'),
      card('sheet', 'device', [12, 250, 208, 118], 'Workflow sheet',
        'Recent runs: who started each, how it ended, its last steps.'),
    ]),
    zone('Your computer', [262, 0, 420, 420], [
      card('host', 'board', [276, 40, 180, 118], 'Workflow host',
        'Decides the run and its request ID. Checks schedules every 30 s.'),
      card('board', 'board', [522, 40, 146, 118], 'Board',
        'Queues the request, marked with the workflow’s name.'),
      card('state', 'store', [276, 250, 180, 118], 'workflows.state',
        'Every workflow and its recent runs, on disk before a run is queued.'),
      card('stream', 'board', [522, 250, 146, 118], 'Event stream',
        'The run ends with its request: done, failed or stopped.'),
    ]),
    zone('Agent', [716, 0, 244, 420], [
      card('agent', 'agent', [730, 40, 218, 118], 'Board’s agent',
        'Takes the run as it takes any request.'),
      card('fresh', 'agent', [730, 250, 218, 118], 'Or a fresh agent',
        'Started at the workflow’s own model, takes this run only, then ends.'),
    ]),
  ],
  arrows: [
    arrow('play', 'host', 'play', 'device', [[220, 99], [276, 99]], [248, 86]),
    arrow('host', 'board', 'queue', 'board', [[456, 99], [522, 99]], [489, 86]),
    arrow('board', 'agent', 'request', 'board', [[668, 99], [730, 99]], [699, 86]),
    arrow('host', 'state', 'write', 'store', [[366, 158], [366, 250]], [396, 204]),
    arrow('host', 'fresh', 'start', 'agent',
      [[456, 136], [490, 136], [490, 396], [839, 396], [839, 368]], [664, 396]),
    arrow('agent', 'stream', 'answer', 'agent',
      [[760, 158], [760, 204], [700, 204], [700, 280], [668, 280]], [730, 204]),
    arrow('fresh', 'stream', 'answer', 'agent', [[730, 330], [668, 330]], [699, 317]),
    arrow('stream', 'state', 'ended', 'store', [[522, 309], [456, 309]], [506, 296]),
    arrow('state', 'sheet', 'runs', 'device', [[276, 309], [220, 309]], [248, 296]),
  ],
  foot: 'Computer restarts mid-run → the same request is queued again and the board returns the ' +
    'first receipt. A fresh agent that does not take its run within 2 min → the run fails.',
}

export const diagrams: Record<string, Diagram> = {
  overview,
  requests,
  edits,
  storage,
  access,
  scripts,
  trust,
  pairing,
  handshake,
  agents,
  workflows,
}
