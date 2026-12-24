# Workflows

A workflow is a recipe an agent wrote: a name, a board and words. Its trigger says what starts a
run: someone playing it, always, and a schedule if it has one. A run is an ordinary request on
that board, taken by a fresh agent started for it at the workflow's model, with the recipe as
its note and its steps as the run's log. It runs once, on its own, and reports back. Behind the flag
`workflows`, off.

Two things a person meets: **workflow** and **trigger**. Underneath are three general pieces,
each of use beyond workflows.

## The board event stream

One feed of what happened on the host, in order: `request_arrived` and `request_ended` (with its
outcome). Each entry has a number, `seq`, that only grows. A reader keeps the number it has
handled, its cursor, and asks for what comes after it.

- **Typed.** A kind from a closed list. Room for more (a take kept, a member left) by adding a
  kind, never by changing one.
- **Durable.** `board_stream.state`, one bounded file, written atomically. It is written only
  when something new is noted, never for a status line.
- **Bounded.** The last 256 entries. A reader whose cursor fell behind the oldest kept is told
  `gap`: it learns it missed some, never silently.
- **Once.** The stream notes what it has said of each request still in a journal (arrived,
  ended) in the same file. Noting is idempotent: a request ends in the stream once, however often
  its journal is looked at.
- **Derived.** The stream looks at each board's journal (`BoardEvents`) when it commits and when
  the board opens. It never adds a second mutable copy of a request: only that it arrived and how
  it ended. A crash between a journal write and the stream write is caught up when the board
  next opens; boards with a run still open are opened when the workflows start.

A reader resumes after a restart from the cursor it saved with its own effects, in the same
write: the workflows' reader saves its cursor and the runs it ended together.

Could later be views of the stream (not changed now): the catch-up in `request_listener.ts`, the
registry's `subscribe`/`requests_ready`/`agents_watch`, Home's latest and news
(`board_latest.ts`, `board_news.ts`) and the `since=` long-polls of `http_todos`,
`http_follow` and `http_takes`, each of which keeps a counter of its own today.

## Run outcome

How agent work ended, in one record: `done`, `failed` or `stopped`, with a short output (the
answer's first 1000 characters and its title) and the request's newest steps (its `WorkStep`
log, at most 12). It is derived from a request that has ended; the request's fields stay as they are.

| Request ended as | Outcome |
| --- | --- |
| `updated` | done |
| `failed` with `stopped` (the person's Stop) | stopped |
| `failed` with `interrupted` (the host lost the work) | failed |
| `failed` retired, agent left, or the agent's own failure | failed |

Interrupted counts as **failed**: stopped means a person chose to end it. An interruption is the
host's loss; the run did not finish and nothing waits on a person.

## Workflow and trigger

`workflows.state`, one bounded file kept like the to-do store: at most 32 workflows and the last
64 runs, and the stream reader's cursor.

A trigger is manual, scheduled, or both. Nothing else.

- **Manual, always.** A run starts when someone plays the workflow: the person's Play on the
  page, or an agent's `yink workflow-play` (a camera agent later starts workflows the same way).
  Each play gives a key, and a play again with the same key, from whoever, is the same run:
  one run per workflow and key, across retries and restarts (OnePerKey). The run says who
  started it: the person, the agent by its name, or the schedule.
- **A schedule, if switched on** (off by default): days of the week and one to twelve times of
  day on this computer's clock. A scheduled workflow can still be played at any time. The next due time is
  kept with the workflow. When it is due, a run is decided in the same write that moves it to
  the first due time after now: each due time runs at most once, and a host that was off
  across several runs once when it starts, not once per time missed. Past the run bound the
  run is refused and the due time still moves on ([Schedule.tla](Schedule.tla)). Its key is
  the due time.
- **A window**, if given: a first day and a last day, each optional. Nothing runs for a due
  time before the first day or after the last, nor once the last day is over (InWindow): such
  a due time only moves on. A time missed inside the window, found while the window is still
  open, runs once on restart (MissedRun). Past its last day the schedule shows as ended; Play
  still works.
- **Until it is done**, if chosen in place of a last day: the agent of a run says so, and why,
  with `yink workflow-done`. From then nothing runs on the schedule (NothingAfterDone) and it
  shows as done; Play still works. Said again, nothing changes. Its settings set anew, or the
  schedule switched on again, begin it anew.
- **Switched off**, a schedule keeps its days, time and window, and switched on again it has
  them back, its next due time worked out from then.

There is no trigger on another workflow and none in an agent's own words. Workflows chain only
when an agent, in one run, plays the next workflow.

A run is decided before it starts: written as `starting` with its own request id, then queued,
then `started`. After a crash a `starting` run is queued again with the same id, and the
board's replay returns the first receipt, so it starts once (AtMostOnce). A board that refuses
it (full, gone) ends the run `failed` at once; that is its one outcome. The stream reader ends a
run from its request's end, and saves its cursor in the same write.

## A model of its own, always

Every workflow names a model and thinking level of one of this computer's agents (Claude or
ChatGPT), and every run is run by a fresh agent started for it, at that model and level, as
Start does. The board's own agents never take a run. A workflow added without a model gets the
default: the first Claude set up on this computer, else the first ChatGPT, at the model its
program starts with. A workflow kept from before, with no model, is given that default when the
workflows open; until then a run of it starts the default agent at its own model. A change can
pick another model, never none.

- The run is decided and written `starting` as any other. The host then starts an agent for it
  with the run's request id; it never queues the request itself.
- The agent joins the board and asks to take the run by that id. The first ask of a run still
  `starting`, while the flag is on, queues the request addressed to that agent, and the run is
  `started`, naming the agent that took it. Every other ask is refused and its agent ends
  (OneTaker). No agent already on the board can take it (OwnModel), and the agent started for
  it takes nothing else.
- The agent ends once its run has ended.
- After a restart a `starting` run gets an agent started again; one started before the restart
  may still ask, and whichever asks first takes it.
- No agent set up, or its model no longer offered: the run ends `failed` at once,
  saying so. A run no agent took within two minutes ends `failed`, as a refused one does.

Who started the run is kept as before: the start is unchanged, only who queues it is.

## The rest of the host

- **The flag.** Off, the route and commands are gone and nothing starts: the host asks the
  flag before each start and each read of the stream, so switching it off while running stops
  new runs at once (StartsOnlyOn).
- **A damaged stream.** It begins again, and the workflows rebuild their open runs from the
  boards' journals: a run whose request has ended takes its outcome from the journal.
- **Deleting a board** removes its workflows and their runs.
- **In the chat** a run is marked as the workflow's: its name, and Workflow as who asked.
- **Stop** stops a run's request as the person's Stop does: the run ends `stopped`.
- **Commands.** `yink workflow-list`, `workflow-add`, `workflow-change`, `workflow-play`,
  `workflow-stop` and `workflow-remove`, flagged with the route. A bound agent speaks for its
  own board; the person, on this computer, for any. Play takes a key: the same key is the
  same run, as the person's Play.

## What must stay true ([Workflows.tla](Workflows.tla))

| Property | Promise |
| --- | --- |
| AtMostOnce | Each run is queued on its board at most once, across replay. |
| OnePerKey | One run per workflow and key, whether the person or an agent plays it. |
| SaysWho | Each run names who started it. |
| OneTaker, OwnModel | Every run is queued by one agent started for it, and by no board agent. |
| CurrentAttempt | Only the agent launched for the current attempt may take a run, never an earlier failed attempt. |
| OneOutcome, OutcomeFinal | A run that ends has one outcome event and its outcome never changes. |
| EndsReported | A request that ends is eventually the run's outcome. |
| StartsOnlyOn | No run starts while the flag is off. |
| OncePerDue, DueAhead | A due time decides at most one run, and the next due time is past it. |
| MissedOnce, OnlyWhenDue | Times missed while off run once; nothing runs before it is due. |
| InWindow, MissedRun | Nothing runs outside the window; a time missed inside it runs once. |
| Fires | A due time is eventually decided, while the flag stays on. |

The liveness assumes the host is eventually up and running its readers (weak fairness on noting
an end, consuming the stream and queuing a decided run). An agent that never answers holds its
run open: that is the agent's, not the workflow's, to settle (Stop ends it `stopped`).

The liveness properties hold for behaviours where the flag ends on.

Model bounds: two workflows, two run slots, two keys, two plays by the person or an agent,
the flag switched twice, and two agents started for each run.
Schedule: two times in a period of three over six ticks, three runs, a window from
the second tick to the fourth, done said at any time after a run. The stream's eviction (`gap`) and the arrival events are
implementation tests.
