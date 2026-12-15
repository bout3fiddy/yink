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
- `schedule`: specified, not built. It needs a durable clock: the next time due, kept with the
  workflow, a run decided at most once per due time in the same write that moves it on, and a
  missed time run once on restart, not once per time missed.

A follower's cause is the run it follows: one run per upstream run and workflow, however often
the end is read. A run is decided before it starts: written as `starting` with its own request id, then queued,
then `started`. After a crash a `starting` run is queued again with the same id, and the board's
replay returns the first receipt, so it starts once. A board that refuses it (full, gone) ends
the run `failed` at once; that is its one outcome.

## Where it is now

Built: the stream, the outcome, workflows with `manual` and `after`, and `/api/workflows`
(GET the workflows, GET `?after=<seq>` the stream, POST add, trigger, remove, play). An agent
by its board binding writes and plays its own board's workflows. No command line, no page.
The stream and the workflows open when the server starts with the flag on, or at the route's
first use; before, nothing is read or written. Switched off while running, they stop being
reachable at once and stop running at the next start.

Not yet: a damaged stream file begins again, and a run whose end it lost waits (reading the
journal for open runs would settle it). Removing a board leaves its workflows. A run is shown
in the chat as the person's own request would be.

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

The liveness assumes the host is eventually up and running its readers (weak fairness on noting
an end, consuming the stream and queuing a decided run). An agent that never answers holds its
run open: that is the agent's, not the workflow's, to settle (Stop ends it `stopped`).

Model bounds: three workflows, two Plays, four run slots, one follower per workflow, chain
bound one. The stream's eviction (`gap`) and the arrival events are implementation tests.
