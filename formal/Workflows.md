# Workflows

A workflow is a recipe an agent wrote: a name, a board and words. A trigger turns something that
happened into one run of it. A run is an ordinary request on that board, with the recipe as its
note and its steps as the run's log. It runs once, on its own, and reports back. Behind the flag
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
write. That is what makes a start happen once: the trigger reader saves its cursor and the runs
it decided on together.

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
host's loss; the run did not finish and nothing waits on a person. Both start nothing downstream.

## Workflow and trigger

`workflows.state`, one bounded file kept like the to-do store: at most 32 workflows and the last
64 runs, and the trigger reader's cursor.

- `manual`: Play. The asker gives a key; Play again with the same key is the same run.
- A trigger can be changed later, checked as when it was added.
- `after <workflow>`: when a run of that workflow ends `done`, a run starts with its output as
  input. Refused when it would close a cycle, or make a chain longer than 4. A workflow another
  one follows cannot be removed.
- `schedule`: days of the week and a time of day on this computer's clock. The next due
  time is kept with the workflow. When it is due, a run is decided in the same write that moves
  it to the first due time after now: each due time runs at most once, and a host that was off
  across several runs once when it starts, not once per time missed. Past the run bound the run
  is refused and the due time still moves on ([Schedule.tla](Schedule.tla)).
- `custom` ("In your own words"): not built. An agent's predicate would run on this computer,
  and the only wall the app has for agent code is the browser's sandboxed frame
  (`client/script_sandbox.ts`); `cli/script_try.ts` says itself that node:vm is no wall. It is
  left off the When sheet until there is a safe place to run it, or it becomes data (a
  declarative matcher over stream fields) rather than code.

A workflow is active or paused. Paused, nothing starts it but Play.

A follower's cause is the run it follows: one run per upstream run and workflow, however often
the end is read. A run is decided before it starts: written as `starting` with its own
request id, then queued, then `started`. After a crash a `starting` run is queued again with the same id, and the board's
replay returns the first receipt, so it starts once. A board that refuses it (full, gone) ends
the run `failed` at once; that is its one outcome.

## The rest of the host

- **The flag.** Off, the route and commands are gone and nothing starts: the host asks the
  flag before each start and each read of the stream, so switching it off while running stops
  new runs at once (StartsOnlyOn).
- **A damaged stream.** It begins again, and the workflows rebuild their open runs from the
  boards' journals: a run whose request has ended takes its outcome from the journal.
- **Deleting a board** removes its workflows and their runs. It is refused while a workflow
  of another board follows one of them, and says which.
- **In the chat** a run is marked as the workflow's: its name, and Workflow as who asked.
- **Stop** stops a run's request as the person's Stop does: the run ends `stopped`.
- **Commands.** `yink workflow-list`, `workflow-add`, `workflow-change`, `workflow-play`,
  `workflow-stop` and `workflow-remove`, flagged with the route. A bound agent speaks for its
  own board; the person, on this computer, for any. Play takes a key: the same key is the
  same run.

## What must stay true ([Workflows.tla](Workflows.tla))

| Property | Promise |
| --- | --- |
| AtMostOnce | Each run is queued on its board at most once, across replay. |
| OnePerCause | Each event the trigger reader consumes leads to at most one run. |
| Acyclic, NoRestart | No trigger closes a cycle; a chain never starts a workflow already in it. |
| ChainBound | A chain is never longer than its bound. |
| OneOutcome, OutcomeFinal | A run that ends has one outcome event and its outcome never changes. |
| DoneOnly | Only a `done` run starts what follows it. |
| EndsReported | A request that ends is eventually the run's outcome. |
| Follows | A follower that existed when its upstream ended `done` eventually starts. |
| StartsOnlyOn | No run starts while the flag is off. |
| OncePerDue, DueAhead | A due time decides at most one run, and the next due time is past it. |
| MissedOnce, OnlyWhenDue | Times missed while off run once; nothing runs before it is due. |
| Fires | A due time is eventually decided, while the flag stays on. |

The liveness assumes the host is eventually up and running its readers (weak fairness on noting
an end, consuming the stream and queuing a decided run). An agent that never answers holds its
run open: that is the agent's, not the workflow's, to settle (Stop ends it `stopped`).

The liveness properties hold for behaviours where the flag ends on.

Model bounds: four workflows, one Play, four run slots, one follower per workflow, chain bound
two, the flag switched twice. Schedule: a period of two over six ticks, three runs. The stream's eviction (`gap`) and the
arrival events are implementation tests.
