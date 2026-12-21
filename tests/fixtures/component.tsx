// Browser entry for the component journeys. Only the surrounding screen and
// the board's responses are fixtures. The controls own their normal state.
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import 'tldraw/tldraw.css'
import { AskSheet } from '../../src/client/ask_sheet'
import { ChatDrawer } from '../../src/client/chat_drawer'
import { ChatPane } from '../../src/client/chat_pane'
import { use_board_chat } from '../../src/client/chat_state'
import { draft_empty, draft_save, send_prepare } from '../../src/client/chat_delivery'
import { HomeLines } from '../../src/client/home_lines'
import type { Ask } from '../../src/shared/board_asks'
import { asks, session } from './component_data'
import '../../src/client/home_page.css'
import '../../src/client/styles.css'

// Home's lines of what waits. An answer checked on another device leaves them as Home's next
// list would take it away: `checked_elsewhere` names it by its title.
function Home() {
  const [shown, show] = useState(asks)
  const [ask, open] = useState<Ask | null>(null)
  const tick = (done: Ask) => show((lines) => lines.filter((one) => one.id !== done.id))
  const cards = { asks: shown, list: [], onOpen: open, onTick: tick }
  const elsewhere = (title: string) => show((lines) => lines.filter((one) => one.title !== title))
  Object.assign(window, { checked_elsewhere: elsewhere })
  return (
    <>
      <main className="home">
        <HomeLines
          scope="home"
          waiting={shown}
          working={[]}
          list={[]}
          onAsk={open}
          onAgent={() => {}}
          onCheck={(done, checked) => checked && tick(done)}
        />
      </main>
      <AskSheet {...cards} ask={ask} untickable={() => false} onChoose={() => {}} />
    </>
  )
}

function Chat() {
  const chat = { session, linked: true, online: true, editor: null, viewing: true }
  const talk = use_board_chat(chat, 'board')
  return (
    <div className="board" data-chat="true">
      <ChatDrawer role="draw" open half onClose={() => {}}>
        <ChatPane {...talk} title="Bay" role="draw" linked online onOpenCanvas={() => {}} />
      </ChatDrawer>
    </div>
  )
}

if (location.hash === '#waiting') {
  // A saved unconfirmed message, restored through the ordinary draft reader.
  const voice = { session, type: 'audio/webm', seconds: 2, audio: 'GkXfowAAAAAAAAAA' } as const
  const pending = send_prepare('', undefined, undefined, voice)
  const stores = { local: localStorage, tab: sessionStorage }
  draft_save(session, stores, { ...draft_empty, pending })
}

createRoot(document.getElementById('root')!).render(location.hash === '#chat' ? <Chat /> : <Home />)
