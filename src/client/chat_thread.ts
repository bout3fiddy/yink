import { assert } from "../shared/assert";
import { draft_untitled, status_focus } from "../shared/agent_marks";
import type { AgentMessage, AskedItem, ChatItem } from "../shared/board_chat";
import {
  event_kind_retired,
  event_state_terminal,
  type EventState,
  type WorkflowMark,
  type WorkStep,
} from "../shared/whiteboard";
import type { Question } from "../shared/whiteboard";
import type { Send } from "./chat_delivery";
import { lane_named, lane_of, type Joined } from "./chat_lanes";

export type LocalState = "sending" | "unconfirmed";
export type ReceiptState = EventState | LocalState;

export type Local = {
  readonly send: Send;
  readonly state: ReceiptState;
  readonly at_ms: number;
  readonly detail: string;
};

export type Mine = {
  readonly type: "mine";
  readonly key: string;

  readonly lane: string | null;
  readonly claim?: string;
  readonly text: string | null;

  readonly workflow?: WorkflowMark;

  readonly agent_sent?: true;

  readonly guest_name?: string;
  readonly include_sketch: boolean;
  readonly cropped?: true;

  readonly pictures_count?: number;
  readonly request_id: string | null;
  readonly voiced?: number;
  readonly voiced_peaks?: readonly number[];

  readonly filmed?: true;
  readonly filmed_seconds?: number;

  readonly heard?: string;
  readonly takes_heard?: string;
  readonly hearing?: true;
  readonly selected_count?: number;
  readonly sketch_hash: string | null;
  readonly shapes_count: number | null;
  readonly at_ms: number;
  readonly state: ReceiptState;
  readonly local: boolean;

  readonly detail: string | null;
};

export type Answer = {
  readonly type: "answer";
  readonly author?: string;
  readonly key: string;
  readonly lane: string | null;

  readonly seq?: number;
  readonly text: string;
  readonly at_ms: number;
  readonly failed: boolean;
  readonly canvas_revision: number | null;
  readonly canvas_page?: string;
  readonly unread: boolean;

  readonly writing?: true;
  readonly status?: string;
  readonly at_work?: boolean;

  readonly request?: string;

  readonly question?: Question;

  readonly steps?: readonly WorkStep[];

  readonly said?: readonly WorkStep[];
};

export type Asked = {
  readonly type: "asked";
  readonly key: string;
  readonly event: string;
  readonly lane: string | null;
  readonly by: string;
  readonly to: string;
  readonly from?: string;

  readonly at?: string;
  readonly visiting: boolean;

  readonly replier_lane: boolean;
  readonly seq?: number;
  readonly text: string;
  readonly reply: string | null;
  readonly failed: boolean;
  readonly at_ms: number;
  readonly answered_ms: number | null;
  readonly question?: Question;
};

export type Entry = Mine | Answer | Asked;

export const work_docked = (entry: Entry): boolean =>
  entry.type === "answer" &&
  entry.writing === true &&
  entry.text === "" &&
  entry.said === undefined;

export function row_key(entry: Entry): string {
  return entry.type === "mine" ? entry.request_id ?? entry.key : entry.key;
}

const receipt_labels: Record<ReceiptState, string> = {
  sending: "Sending",
  unconfirmed: "Not confirmed",
  queued: "Queued on the computer",
  received: "Received by your agent",
  working: "Agent is working",
  updated: "Done",
  failed: "Failed",
};

export const receipt_label = (state: ReceiptState) => receipt_labels[state];

export const receipt_trouble = (state: ReceiptState) =>
  state === "failed" || state === "unconfirmed";

export const receipt_ended = (state: ReceiptState) =>
  state === "updated" || state === "failed";

type Ordered = { order: number; entry: Entry }[];

function request_rows(
  ordered: Ordered,
  items: readonly ChatItem[],
  messages: readonly AgentMessage[],
  joined: Joined,
  read_seq: number | null,
): void {
  for (const item of items) {
    const prior = item.prior_answers ?? 0;
    const order = prior * 2 + 1;
    const lane = lane_of(joined, item.claim, item.text);
    ordered.push({ order, entry: mine_of(item, lane) });
    const answer = answer_of(item, read_seq, lane);

    if (answer !== null) {
      const seq = item.answer_seq ?? 0;
      const split = messages.some(
        (m) => prior < m.answer_seq && m.answer_seq < seq,
      );
      const placed = item.answer_seq !== null && (split || item.claim);
      ordered.push({ order: placed ? seq * 2 : order, entry: answer });
    }
  }
}

function message_rows(
  ordered: Ordered,
  messages: readonly AgentMessage[],
  joined: Joined,
  read_seq: number | null,
): void {
  for (const message of messages) {
    ordered.push({
      order: message.answer_seq * 2,
      entry: {
        type: "answer",
        key: `agent:${message.answer_seq}`,
        lane: lane_of(joined, message.author, null),
        seq: message.answer_seq,
        ...(message.author && { author: message.author.label }),
        text: message.text,
        at_ms: message.created_at_ms,
        canvas_revision: null,
        failed: false,
        unread: read_seq !== null && message.answer_seq > read_seq,
      },
    });
  }
}

function asked_rows(ordered: Ordered, asked: readonly AskedItem[], joined: Joined): void {
  const chats = new Set([
    ...joined.map((who) => who.label),
    ...ordered.map((o) => o.entry.lane),
  ]);
  for (const item of asked) {
    const entry = asked_of(item, joined, chats);

    if (item.at !== undefined && entry.visiting) continue;

    ordered.push({ order: item.prior_answers * 2 + 1, entry });

    if (!entry.visiting && item.at === undefined) {
      const lane =
        item.to_chat === undefined ? item.to : lane_named(joined, item.to_chat);
      if (lane !== entry.lane && chats.has(lane)) {
        ordered.push({
          order: item.prior_answers * 2 + 1,
          entry: { ...entry, key: `${entry.key}:to`, lane, replier_lane: true },
        });
      }
    }
  }
}

export function thread_entries(
  items: readonly ChatItem[],
  locals: readonly Local[],
  read_seq: number | null,
  messages: readonly AgentMessage[] = [],
  joined: Joined = [],
  asked: readonly AskedItem[] = [],
): Entry[] {
  const ordered: Ordered = [];

  request_rows(ordered, items, messages, joined, read_seq);
  message_rows(ordered, messages, joined, read_seq);
  asked_rows(ordered, asked, joined);

  const entries = ordered
    .sort((a, b) => a.order - b.order)
    .map(({ entry }) => entry);

  for (const local of locals) {
    const known = items.some(
      (item) => item.request_id === local.send.request_id,
    );
    const shown = entries.some((entry) => entry.key === local.send.request_id);

    const lane = lane_of(joined, undefined, local.send.text);

    if (!known && !shown) entries.push(mine_local(local, lane));
  }

  const rows =
    2 * items.length + messages.length + 2 * asked.length + locals.length;
  assert(entries.length <= rows, "one row per send");
  assert(
    new Set(entries.map((entry) => entry.key)).size === entries.length,
    "keys are unique",
  );
  return entries;
}

function asked_of(
  item: AskedItem,
  joined: Joined,
  chats: ReadonlySet<string | null>,
): Asked {
  const ended = event_state_terminal(item.state);
  assert(item.reply === null || ended, "an answer comes only at the end");
  const lane = (label: string, chat: string | undefined) =>
    chat === undefined ? label : lane_named(joined, chat);
  const asker = item.from === undefined ? lane(item.by, item.by_chat) : null;
  const visiting = asker === null || !chats.has(asker);
  return {
    type: "asked",
    key: item.id,
    event: item.id,
    lane: visiting ? lane(item.to, item.to_chat) : asker,
    by: item.by,
    to: item.to,
    ...(item.from !== undefined && { from: item.from }),
    ...(item.at !== undefined && { at: item.at }),
    visiting,
    replier_lane: visiting && item.at === undefined,
    ...(item.answer_seq !== undefined && { seq: item.answer_seq }),
    text: item.text,
    reply: item.reply,
    failed: item.state === "failed",
    at_ms: item.created_at_ms,
    answered_ms: ended ? (item.answered_at_ms ?? item.created_at_ms) : null,
    ...(item.question && { question: item.question }),
  };
}

function mine_of(item: ChatItem, lane: string | null): Mine {
  const retired = event_kind_retired(item.kind);
  return {
    type: "mine",
    key: item.id,
    lane,
    ...(item.claim && { claim: item.claim.label }),
    text: retired ? (item.text ?? "Interpret my sketch") : item.text,
    ...(item.workflow && { workflow: item.workflow }),
    ...(item.agent_sent && { agent_sent: true }),
    ...(item.guest_name !== undefined && { guest_name: item.guest_name }),
    include_sketch: item.include_sketch,
    ...(item.cropped && { cropped: true }),
    ...(item.pictures_count !== undefined && {
      pictures_count: item.pictures_count,
    }),
    request_id: item.request_id,
    ...(item.voiced !== undefined && { voiced: item.voiced }),
    ...(item.voiced_peaks && { voiced_peaks: item.voiced_peaks }),
    ...(item.filmed && { filmed: true }),
    ...(item.filmed_seconds !== undefined && {
      filmed_seconds: item.filmed_seconds,
    }),
    ...(item.heard !== undefined && { heard: item.heard }),
    ...(item.takes_heard !== undefined && { takes_heard: item.takes_heard }),
    ...(item.voiced !== undefined &&
      item.heard === undefined &&
      item.state === "received" && { hearing: true }),
    selected_count: item.selected_count,
    sketch_hash: item.sketch_hash,
    shapes_count: item.shapes_count,
    at_ms: item.created_at_ms,

    state: item.stopped ? "updated" : item.state,
    local: false,
    detail: retired ? item.reply : item.state === "failed" ? item.status : null,
  };
}

function answer_of(
  item: ChatItem,
  read_seq: number | null,
  lane: string | null,
): Answer | null {
  if (event_kind_retired(item.kind)) return null;

  if (item.state === "received" || item.state === "working")
    return answer_begun(item, lane);

  if (!event_state_terminal(item.state) || item.reply === null) return null;

  const seq = item.answer_seq;
  return {
    type: "answer",
    key: `${item.id}:answer`,
    lane,
    ...(seq !== null && { seq }),
    ...(item.claim && { author: item.claim.label }),
    text: item.reply,
    ...(item.steps && { steps: item.steps }),
    ...(item.said && { said: item.said }),
    at_ms: item.answered_at_ms ?? item.created_at_ms,
    failed: item.state === "failed",
    canvas_revision: item.canvas_revision,
    canvas_page: item.canvas_page,
    unread: !item.checked && seq !== null && read_seq !== null && seq > read_seq,
  };
}

function answer_begun(item: ChatItem, lane: string | null): Answer {
  assert(
    !event_state_terminal(item.state) && item.state !== "queued",
    "an agent has it",
  );
  assert(
    item.draft === undefined || item.state === "working",
    "only an agent at work writes",
  );
  const status = item.status === null ? "" : status_focus(item.status).text;
  return {
    type: "answer",
    key: `${item.id}:answer`,
    lane,
    ...(item.claim && { author: item.claim.label }),
    text: draft_untitled(item.draft ?? ""),
    ...(status !== "" && { status }),
    ...(item.steps && { steps: item.steps }),
    ...(item.said && { said: item.said }),
    at_work: item.state === "working",
    request: item.id,
    ...(item.question && { question: item.question }),
    at_ms: item.created_at_ms,
    failed: false,
    canvas_revision: null,
    unread: false,
    writing: true,
  };
}

function mine_local(local: Local, lane: string | null): Mine {
  const { send } = local;
  assert(
    send.include_sketch === (send.sketch_hash !== undefined),
    "a sketch is named if it goes",
  );
  return {
    type: "mine",
    key: send.request_id,
    lane,
    text: send.text ?? null,
    include_sketch: send.include_sketch,
    ...(send.crop && { cropped: true }),
    ...(send.crops && { pictures_count: 1 + send.crops.length }),
    request_id: send.request_id,
    ...(send.voice && { voiced: send.voice.seconds }),
    ...(send.voice?.peaks && { voiced_peaks: send.voice.peaks }),
    ...(send.video && { filmed: true }),
    ...(send.video?.seconds !== undefined && {
      filmed_seconds: send.video.seconds,
    }),
    selected_count: send.selection?.ids.length,
    sketch_hash: send.sketch_hash ?? null,
    shapes_count: null,
    at_ms: local.at_ms,
    state: local.state,
    local: local.state === "sending" || local.state === "unconfirmed",
    detail: local.detail === "" ? null : local.detail,
  };
}

export function thread_working(items: readonly ChatItem[]): ChatItem | null {
  let working: ChatItem | null = null;
  let received: ChatItem | null = null;

  for (const item of items) {
    if (item.state === "working") working = item;

    if (item.state === "received") received = item;
  }

  const found = working ?? received;
  assert(
    found === null || !event_state_terminal(found.state),
    "an ended request is not working",
  );
  assert(
    working === null || found === working,
    "work in hand outranks a receipt",
  );
  return found;
}

export function request_time_ms(request_id: string): number {
  const stamp = parseInt(request_id.slice(0, 8) + request_id.slice(9, 13), 16);
  assert(
    Number.isSafeInteger(stamp) && stamp >= 0,
    "a replay key carries its time",
  );
  return stamp;
}
