// Three ordinary drawings. The only domain rules live in the source sent to the worker.
// Resolve roles after the host has minted IDs, just as an agent does on someone's drawing.
type Shape = { id: string; type: string; x: number; y: number; props: object }
type Link = { id: string; type: 'arrow'; fromId: string; toId: string; props: object }
type Roles = Record<string, string[]>

function drawing() {
  const adds: (Shape | Link)[] = []
  function add(name: string, type: string, x: number, y: number, props: object) {
    adds.push({ id: 'shape:new-' + name, type, x, y, props })
  }
  function text(key: string, x: number, y: number, text: string, scale: number, color = 'black') {
    add(key, 'text', x, y, { font: 'sans', size: 's', autoSize: true, text, scale, color })
  }
  function disc(key: string, x: number, y: number, d: number, color: string,
    text = '', fill = 'solid', size = 's') {
    add(key, 'geo', x - d / 2, y - d / 2, {
      geo: 'ellipse', w: d, h: d, color, fill, dash: 'solid', text, font: 'sans', size,
    })
  }
  function line(key: string, x: number, y: number, dx: number, dy: number, color: string) {
    add(key, 'line', x, y, {
      color, size: 's', dash: 'solid', points: [{ x: 0, y: 0 }, { x: dx, y: dy }],
    })
  }
  function arrow(key: string, a: string, b: string) {
    add(key, 'arrow', 0, 0, { dash: 'solid', color: 'grey', size: 's',
      start: { x: 0, y: 0 }, end: { x: 100, y: 0 } })
    for (const [terminal, to] of [['start', a], ['end', b]]) {
      adds.push({ id: 'binding:new-' + key + terminal, type: 'arrow',
        fromId: 'shape:new-' + key, toId: 'shape:new-' + to,
        props: { terminal, normalizedAnchor: { x: 0.5, y: 0.5 }, isExact: false, isPrecise: false },
      })
    }
  }
  return { adds, text, disc, line, arrow }
}

const music = `
let notes = []
const muted = new Set()
let beat = 0, timer, paused = false
function play() {
  if (paused) return
  const now = notes[beat++ % notes.length]
  if (!muted.has(now.id)) board.tone({hz: parseFloat(now.role), for: 0.44, gain: 0.24})
  board.pose(notes.map(({id,x,y,w}) => {
    const scale = now.id === id ? 1.24 : 1
    const inset = (scale - 1) * w / 2
    return {id, x: x-inset, y: y-inset, scale, opacity: muted.has(id) ? 0.17 : 1}
  }))
}
board.on('scene', (shapes) => {
  notes = shapes.filter(s => s.role !== 'Pause or resume').sort((a,b) => a.x - b.x)
  if (timer) return
  play()
  timer = setInterval(play, 330)
})
board.on('tap', ({id,role,initial}) => {
  if (initial) return
  if (role === 'Pause or resume') {
    paused = !paused
    if (paused) board.hush()
    board.label(id, paused ? 'Paused' : null)
    return
  }
  if (muted.has(id)) muted.delete(id)
  else muted.add(id)
  board.label(id, muted.has(id) ? 'Muted' : null)
  board.pose({id, opacity: muted.has(id) ? 0.17 : 1})
})
`

export function bells() {
  const { adds, text, disc, line } = drawing()
  text('title', 0, 0, 'Rain bells', 2.85)
  text('caption', 0, 80, 'Tap a bell to play. Tap again to mute it.', 1.85)
  disc('pause', 898, 51, 82, 'black', 'Ⅱ   ▷', 'none')
  const roles: Roles = { 'Pause or resume': ['pause'] }
  const tune = [392, 523, 659, 784, 587, 440, 523, 659]
  const colors = ['blue', 'green', 'orange', 'red', 'violet', 'light-blue', 'green', 'orange']
  line('beam', 0, 238, 960, 0, 'black')
  tune.forEach((hz, i) => {
    const x = 60 + i * 120
    const y = Math.round(595 - (hz - 392) * 0.61)
    const key = 'bell' + i
    line('thread' + i, x, 238, 0, y - 238 - 45, 'grey')
    disc('peg' + i, x, 238, 12, 'black')
    disc(key, x, y, 88, colors[i]!)
    const pitch = hz + ' Hz'
    ;(roles[pitch] ??= []).push(key)
  })
  const writable: string[] = []
  return { adds, roles, action: 'Listen', controls: Object.keys(roles), writable, source: music }
}

const supper = `
let jo, seats, guests
function counts(guest) {
  for (const seat of seats) {
    const other = guests.some(g => Math.hypot(g.x-seat.x, g.y-seat.y) < seat.w/2)
    board.label(seat.id, other || seat.id === guest.id ? 'Full' : '1 free')
  }
}
const nearest = x => seats.reduce((a,b) => Math.abs(x-a.x) < Math.abs(x-b.x) ? a : b)
function propose(seat) {
  board.pose({id: jo.id})
  if (nearest(jo.x).id === seat.id) return
  if (guests.some(g => Math.hypot(g.x-seat.x, g.y-seat.y) < seat.w/2)) {
    board.label(seat.id, 'Taken')
    return
  }
  counts(seat)
  board.edit({update: [{id: jo.id, x: seat.x, y: seat.y}]}).then(() => counts(nearest(jo.x)))
}
board.on('scene', shapes => {
  jo = shapes.find(s => s.role === 'Jo')
  seats = shapes.filter(s => s.role === 'Seat')
  guests = shapes.filter(s => s.role === 'Guest')
  counts(nearest(jo.x))
})
board.on('tap', () => propose(seats.find(s => s.id !== nearest(jo.x).id)))
board.on('drag', ({phase,x,y}) => {
  if (phase === 'cancel') board.pose({id: jo.id})
  else if (phase === 'end') propose(nearest(x - jo.w/2))
  else board.pose({id: jo.id, x: x - jo.w/2, y: y - jo.h/2})
})
`

export function dinner() {
  const { adds, text, disc, line } = drawing()
  text('title', 0, 0, 'Garden supper', 2.85)
  text('caption', 0, 80, 'Tap Jo or drag to the empty seat.', 1.85)
  const roles: Roles = { Jo: ['jo'], Seat: [], Guest: [] }
  const names = ['Ravi', 'Luz', 'Max', 'Nia', 'Ada', 'Sam']
  for (const [i, x] of [220, 740].entries()) {
    const color = i ? 'orange' : 'green'
    disc('table' + i, x, 453, 244, color, i ? 'Citrus' : 'Olive', 'semi', 'l')
    for (let j = 0; j < 3; j++) {
      const n = 3 * i + j
      const key = 'guest' + n
      disc(key, x + (j - 1) * 181, j === 1 ? 272 : 453, 94, 'black', names[n], 'none', 'm')
      roles.Guest!.push(key)
    }
    const key = 'seat' + i
    disc(key, x, 634, 94, 'grey', '', 'none')
    roles.Seat!.push(key)
    line('stem' + i, x - 30, 416, 60, -26, color)
    disc('fruit' + i, x + 5, 394, 19, color)
    disc('leaf' + i, x - 14, 412, 14, color)
  }
  disc('jo', 220, 634, 94, 'blue', 'Jo', 'solid', 'xl')
  return { adds, roles, action: 'Arrange', controls: ['Jo'], writable: ['Jo'], source: supper }
}

const network = `
let parts
const off = new Set()
function route() {
  const part = role => parts.find(s => s.role === role)
  const edges = parts.filter(s => s.role === 'Wire')
  const end = (wire, terminal) => wire.links.find(l => l.terminal === terminal)?.id
  const servers = [part('Server A'), part('Server B')]
  const connected = (a,b) => edges.some(w => end(w,'start') === a.id && end(w,'end') === b.id)
  const usable = s => connected(part('Client'), s) && connected(s, part('Store'))
  const online = servers.filter(s => usable(s) && !off.has(s.id))
  const centre = ({transform:t, w,h}) => ({
    x:t.e + (t.a*w + t.c*h)/2, y:t.f + (t.b*w + t.d*h)/2
  })
  const paths = []
  function light(a,b) {
    const p = centre(a), q = centre(b)
    const length = Math.hypot(p.x-q.x, p.y-q.y)
    if (length <= 168) return
    const dx = (q.x-p.x)*84/length, dy = (q.y-p.y)*84/length
    paths.push([{x:p.x+dx,y:p.y+dy},{x:q.x-dx,y:q.y-dy}])
  }
  for (const s of servers) {
    const active = online.includes(s)
    const status = !usable(s) ? 'Disconnected' : !active ? 'Offline' : (100/online.length)+'%'
    board.label(s.id, status)
    board.pose({id:s.id, opacity:active ? 1 : 0.4})
    if (active) { light(part('Client'), s); light(s, part('Store')) }
  }
  board.paths(paths)
  board.label(part('Store').id, online.length ? '100 requests/s' : 'No route')
}
board.on('scene', shapes => { parts = shapes; route() })
board.on('tap', ({id}) => { if (off.has(id)) off.delete(id); else off.add(id); route() })
`

export function routes() {
  const { adds, text, disc, arrow } = drawing()
  text('title', 0, 0, 'Rush hour', 2.85)
  text('caption', 0, 80, 'Tap A or B to reroute traffic.', 1.85)
  disc('client', 85, 439, 150, 'black', 'Client', 'none', 'l')
  disc('store', 875, 439, 150, 'black', 'Store', 'none', 'l')
  disc('a', 480, 302, 150, 'green', 'A', 'solid', 'xl')
  disc('b', 480, 576, 150, 'orange', 'B', 'solid', 'xl')
  arrow('ca', 'client', 'a')
  arrow('cb', 'client', 'b')
  arrow('as', 'a', 'store')
  arrow('bs', 'b', 'store')
  const roles: Roles = {
    Client: ['client'], Store: ['store'], 'Server A': ['a'], 'Server B': ['b'],
    Wire: ['ca', 'cb', 'as', 'bs'],
  }
  const controls = ['Server A', 'Server B']
  return { adds, roles, action: 'Simulate', controls, writable: [], source: network }
}

export function connect(example: ReturnType<typeof bells>, id: (key: string) => string) {
  const { action, source, controls, writable } = example
  const roles = Object.fromEntries(Object.entries(example.roles).map(([k, v]) => [k, v.map(id)]))
  return { action, source, controls, writable, roles }
}
