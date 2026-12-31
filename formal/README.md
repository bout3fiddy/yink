# Checking state transitions

For a new feature, describe what the person can do, what becomes durable and
what must remain true after interruptions. Extend the model and check it before
implementing the change. Add an implementation test at the boundary that could
break the promise. Keep a counterexample small enough to reproduce.

[The journey map](COVERAGE.md) lists the bounds, related browser tests and gaps
for each area. Start with [Workspace](Workspace.tla) for a cross-device flow.

[Control states](states/README.md) lists the operations by subsystem, including
the ones that cross a process, browser or file boundary. Run their finite
transition checks alone with `bun formal/states/check.ts`.

## Run by hand

Use Bun with the checkout's dependencies installed, Java 21 and
[tla2tools.jar](https://github.com/tlaplus/tlaplus/releases). Set `TLA_JAR` to
the jar's absolute path. `JAVA` can name a Java executable outside the path.

```sh
export TLA_JAR=/absolute/path/to/tla2tools.jar
sh formal/verify.sh
DEEP=1 TRACES=1 sh formal/verify.sh
```

[verify.sh](verify.sh) runs outside the build, test and CI paths. It uses
a temporary directory, one worker and a 512 MiB Java heap. Tested with TLC
revision faafd17. The adapters use its labeled DOT format. The script runs
the following checks.

1. [Inventory](inventory.ts) checks that the models, configurations, runner
   and journey map agree. Browser files are indexed only. Playwright runs
   separately in the normal gate.
2. TLC searches the reachable states of each finite configuration and checks
   its invariants and temporal properties. Claims runs for takeover and removal.
   Workspace runs with guest review, a selection and a voice recording.
3. Negative checks change one rule at a time in a temporary configuration.
   Each must violate a named property. With `TRACES=1` the expected violations
   and their traces appear in the output. A syntax error, resource failure or
   different violation fails the run.
4. Bun checks paths through the models and compares selected graphs and decisions
   with the implementation. These comparisons run against the code in this
   checkout, using private fixtures.
5. `DEEP=1` adds five searches. Both Claims configurations get a third request,
   Drafts gets eight submissions and three pending slots, and Revisions tries
   retention windows of one and three.

## What a successful flow means

[flows.ts](flows.ts) checks that a message can lose its receipt, be retried
while viewing a different board, receive a saved answer, be checked on Home
and have its edit undone and repainted. It also requires paths for interruption
after a competing edit, deletion during delivery and guest dismissal.

Starting at every completed outcome, it follows the graph backwards. Every
state except deletion, dismissal, interruption or conflicting new ink must
have a path to a checked answer on Home with the receipt settled and the
stage current. This catches a disabled Send or an unreachable review step
even if all safety conditions still hold. The person, network and agent can
cooperate along that path. Nothing requires them to do so.

The temporal checks use only the fairness assumptions written in each
`Spec`. For example, an enabled poll must eventually run for an answer to
reappear in Chat. Wake assumes a continuously enabled recovery or receiver
reply eventually occurs. A permanent outage, an unavailable disk and a
receiver that never answers all need separate handling.

## Which checks run production code

| Models | Comparison |
| --- | --- |
| Requests | [compare.ts](compare.ts) tries every adapter operation from each state and compares labeled successors in both directions against BoardEvents on simulated disks. |
| History, Admission, Tasks | [clients.ts](clients.ts) runs Undo effects, guest approval and revocation, and task changes through the route and registry. |
| Chat, Speech | [communication.ts](communication.ts) uses the journal, thread, unread and Home projections and the host's recording store. It supplies network and local input events. |
| Composers | [composers.ts](composers.ts) reloads two chat slots from private storage and repeats the graph with new words that match the end of the pending message. |
| Library, Pairing | [host.ts](host.ts) exercises project and board operations and device enrollment on simulated disks. |
| Opening, Media, Pages | [boards.ts](boards.ts) checks staged delivery and shared video retention, plus page choices for every nonempty subset of four pages. |
| Features | [extensions.ts](extensions.ts) checks the feature registry over all switch combinations. |
| Agents | [agents.ts](agents.ts) compares the wait detector with all permitted and refused new destinations for each free asker in the five-agent graph. |
| Turns | [turns.ts](turns.ts) drives HostCore with two messages, wire echoes, stops, an unrelated agent whose work is paused between steps or when an answer is late, questions kept through Stop, and results. Checks the order of acknowledgements, in-hand requests and interrupts. |
| Held | [held.ts](held.ts) uses HeldPeer and HttpWork with delayed responses, request number reuse, cancellation and shutdown. |
| Roads | [roads.ts](roads.ts) replays each route decision through DirectRoad, in-memory line framing and the handshake filter. It controls meeting outcomes and line loss. |

[edges.ts](edges.ts) follows every labeled edge for the listed transition
adapters, starting from one shortest history per source state. It compares
the projected variables before and after the action. These checks can miss
behavior hidden by the projection, disabled actions and other histories
that reach the same projection. Decision checks cover only their listed
operations. Workspace itself and the remaining models are design checks.
No model proves equivalence of the whole application to the specification.

## Recovery assumptions and regression tests

- [Registry interruptions](../src/server/interruption.test.ts) exercise the
  phase, draft, question and ownership combinations and crashes after rename.
  Claims abstracts inspection as current or stale and admits one ownership
  change. Requests explores repeated reopening.
- [Guest retention](../src/server/draft_retention.test.ts) checks real capacity.
  [Approval](../src/server/multiplayer_security.test.ts) covers Unicode, selection
  bounds and storage failure. Only a definite refusal restores the pending entry.
- [Workspace recovery](../src/server/workspace_recovery.test.ts) checks cold
  cleanup, retry and disk errors. A file replacement is atomic in the models.
  A live process can also see a failed directory sync after rename. The cache
  must be reloaded and an unconfirmed add checked before repeating it.
- [Composer tests](../src/client/composer_slots.test.ts) include blocked writes
  and a failed cleanup. Transfers checks that a copy survives. Two storage
  keys cannot commit atomically. A crash between copy and cleanup can leave
  both. [Chat journeys](../tests/chat.e2e.ts) check real reloads and retries.
- [Receiver tests](../tests/board_wake.test.ts) exercise stopped requests with
  delayed and lost replies. [Agent waits](../src/server/ask_waits.test.ts)
  check cycles independent of the depth of any one message.
- [Native edits](../src/server/native_scene.test.ts) and the
  [simulation](../src/simulation/main.ts) exercise real records and faults.
  Revisions assumes serialized unique appends, stable request ids and
  unambiguous recovery evidence. Canvas models conflicting writes separately.

When changing a rule, update its actions, property and implementation test.
For a new model add a small configuration, a passing run, a deliberate fault
and a row in the journey map. Document the bounds, the code exercised and any
environmental assumptions.

The local Rust peer check also uses rustc (edition 2021). Rtc models one peer with two
independent data channels. `rtc.ts` replays every labeled TLC edge, including invalid events
and input after shutdown, against the same reducer used by the host. The graph covers
admission and effects. The pipe tests cover actual bytes and the browser trial measures ICE,
transport and application latency together. Join separately models the conditions for reusing
a paired opening. Neither model proves network liveness.

PeerSlots models a two-slot device. A failed startup cannot admit a meeting.
Revocation stops replies immediately. Closing takes away access but holds the slot
until exit. The tests in direct.test.ts cover the larger per-device and total limits,
including replacement while a previous child is still closing.
Run these four models and their negative checks with `NATIVE_ONLY=1 sh formal/verify.sh`.

Frames follows admitted browser parts through each Rust lane. `frames.ts` replays every edge
against the joiner, checking both held lengths, the early Live count and each output. Four
maximum pieces and three possible endings cover a too-short frame, an exact fit and one
byte over. The model abstracts contents and assumes ordered messages. Rtc controls admission
after a channel closes. The separate differential checks compare actual bytes.

Png follows one axis of the Rust area scaler. Each source pixel contributes to at most
two output pixels. Check all source sizes through 16 and every non-growing target. The
cumulative weights after every step must match the prefix of source pixels consumed.
`png.ts` replays each labeled transition against the compiled Rust reducer. The separate
[worker checks](../native/png/README.md) compare actual picture bytes after decoding.
