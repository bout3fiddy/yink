import { assert } from '../shared/assert'
import { Button } from './button'
import { MediaSent } from './chat_media'
import { AnswerText, SlipText, YesRows } from './chat_message'
import type { ChatProps } from './chat_pane'
import { lane_words } from './chat_lanes'
import {
  receipt_ended,
  receipt_label,
  receipt_trouble,
  thread_entries,
  type Mine,
} from './chat_thread'
import { Wave } from './chat_voice'
import { icon_boards, icon_play, icon_retry } from './icons'
import { Fold } from './motion'

import { time_of } from './clock'

export { time_of }

type MineProps = Pick<ChatProps, 'composer' | 'composer_props'> & {
  mine: Mine

  named: readonly string[]
  in_lane: readonly string[]
}

export function MineMessage({ mine, composer, composer_props, named, in_lane }: MineProps) {
  if (mine.workflow !== undefined) return <WorkflowAsked mine={mine} name={mine.workflow.name} />

  const agent = mine.agent_sent === true
  const words = mine.text === null ? null : lane_words(mine.text, named, in_lane)
  const media = mine.cropped === true || mine.filmed === true
  const sketched = mine.include_sketch || mine.selected_count !== undefined
  const takes_heard = mine.takes_heard ?? (mine.voiced === undefined ? mine.heard : undefined)
  const recorded = mine.voiced !== undefined &&
    mine.heard !== undefined &&
    mine.heard !== takes_heard
  const heard = recorded || mine.hearing === true
  const said = words !== null && words !== ''
  return (
    <li
      className={agent ? 'chat__mine chat__run' : 'chat__mine'}
      data-state={mine.state}
      data-local={mine.local}
    >
      {agent && (
        <p className="chat__from">
          <span className="chat__who">Agent</span>
        </p>
      )}
      {media && <MediaSent mine={mine} thumbs={composer.thumbs} session={composer_props.session} />}
      {(mine.voiced !== undefined || heard || takes_heard !== undefined || sketched || said) && (
        <div className={agent ? 'chat__answer' : 'chat__slip'}>
          {mine.voiced !== undefined && (
            <span className="chat__sketch chat__said">
              {mine.voiced_peaks && <Wave peaks={mine.voiced_peaks} />}
              <span className={mine.voiced_peaks ? 'visually-hidden' : 'chat__length'}>Voice</span>
            </span>
          )}
          {heard && (
            <p
              className="chat__heard"
              data-hearing={mine.hearing === true}
              aria-busy={mine.hearing}
            >
              {mine.heard ?? <span className="visually-hidden">Listening to the recording</span>}
            </p>
          )}
          {sketched && <SketchSent mine={mine} />}
          {said &&
            (agent ? (
              <YesRows.Provider value={null}>
                <AnswerText text={words} />
              </YesRows.Provider>
            ) : (
              <SlipText text={words} />
            ))}
          {takes_heard !== undefined && <p className="chat__heard">{takes_heard}</p>}
        </div>
      )}
      <div className="chat__receipt" data-trouble={receipt_trouble(mine.state)}>
        <span className="chat__mark" data-ended={receipt_ended(mine.state)} aria-hidden="true" />
        <span>{receipt_words(mine)}</span>
        {mine.state === 'unconfirmed' && (
          <Unconfirmed composer={composer} composer_props={composer_props} />
        )}
      </div>
      {mine.detail !== null && <p className="chat__detail">{mine.detail}</p>}
    </li>
  )
}

function WorkflowAsked({ mine, name }: { mine: Mine; name: string }) {
  return (
    <li
      className="chat__mine chat__run"
      data-place="workflow-mark"
      data-state={mine.state}
      data-local={mine.local}
    >
      <p className="chat__from">
        <span className="chat__who">
          <span className="chat__run-mark" aria-hidden="true">
            {icon_play}
          </span>
          Workflow
        </span>
      </p>
      <p className="chat__run-name">{name}</p>
      <div className="chat__receipt" data-trouble={receipt_trouble(mine.state)}>
        <span className="chat__mark" data-ended={receipt_ended(mine.state)} aria-hidden="true" />
        <span>{receipt_words(mine)}</span>
      </div>
      {mine.detail !== null && <p className="chat__detail">{mine.detail}</p>}
    </li>
  )
}

function Unconfirmed({ composer, composer_props }: Pick<ChatProps, 'composer' | 'composer_props'>) {
  const sendable = !composer.busy && composer_props.online && composer_props.linked
  return (
    <>
      <Button
        kind="quiet"
        className="chat__discard"
        disabled={composer.busy}
        onClick={composer.discard}
      >
        Discard
      </Button>
      <Button
        kind="pill-quiet"
        className="chat__again"
        disabled={!sendable}
        onClick={composer.retry}
      >
        {icon_retry}
        Send again
      </Button>
    </>
  )
}

export function Waiting(props: ChatProps) {
  const { composer, chat, lane } = props
  const pending = composer.pending
  const waits = pending !== null && props.waiting_shown !== true
  const local = composer.locals.filter((one) => one.send.request_id === pending?.request_id)
  const [mine] = waits ? thread_entries([], local, null) : []
  const in_lane = lane === null ? [] : [lane]
  return (
    <Fold open={mine?.type === 'mine'}>
      {mine?.type === 'mine' && (
        <ol className="chat__log chat__waiting" aria-label="Waiting to be sent">
          <MineMessage {...props} mine={mine} named={chat.agents} in_lane={in_lane} />
        </ol>
      )}
    </Fold>
  )
}

export function receipt_words(mine: Mine): string {
  const time = time_of(mine.at_ms)
  const held = mine.state === 'received' || mine.state === 'working' || mine.state === 'updated'
  assert(time !== '', 'a receipt has its time')
  return held ? time : `${receipt_label(mine.state)}, ${time}`
}

function SketchSent({ mine }: { mine: Mine }) {
  const shapes = mine.selected_count ?? mine.shapes_count
  const count = shapes === null ? '' : `, ${shapes} ${shapes === 1 ? 'shape' : 'shapes'}`
  const name = mine.selected_count ? 'Selection' : 'Sketch'
  const label = `${name}${count}`
  const snapshot = mine.sketch_hash ? `, ${mine.sketch_hash}` : ''

  return (
    <span className="chat__sketch" role="img" aria-label={label} title={label + snapshot}>
      {icon_boards} {mine.selected_count ? label : name}
    </span>
  )
}
