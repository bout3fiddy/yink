# Checking state transitions

For a new feature, write down the states, actions and promises first. Include the
point where a write becomes durable, who may act after a restart and what a retry
can observe. Model that in TLA+ and check it before implementing the transitions.
Keep a small counterexample as a regression against the code.

## Run by hand

Use Bun with the checkout's dependencies installed, Java 21 and
[tla2tools.jar](https://github.com/tlaplus/tlaplus/releases). Set `TLA_JAR` to
the jar's absolute path. `JAVA` can name a Java executable outside the path.

```sh
TLA_JAR=/absolute/path/to/tla2tools.jar sh formal/verify.sh
```

The script uses one worker with a 512 MiB Java heap and a temporary directory.
It runs outside the build, unit tests and CI. It checks the full reachable
graph for each finite configuration, including temporal properties. It then
changes one rule at a time and requires the named property to fail. Set
`TRACES=1` to see these counterexamples. A syntax error, resource failure or
different violation fails the run. Tested with TLC revision faafd17.

Set `DEEP=1` for five additional checks. Both Claims configurations get a
third request, Drafts gets eight submissions and three pending slots, and
Revisions tries retention windows of one and three. These bounds exercise
both sides of the production rules with small state spaces.

## Scope of the checks

| Model | Bounds | What must hold |
| --- | --- | --- |
| [Requests](Requests.tla) | One durable request, one registry change | A draft belongs to work in progress. A question belongs to an active request. Only an agent answer increments the count. Reopening respects an interruption, including before the next journal write. |
| [Claims](Claims.tla) | Two requests and two identities, run separately for takeover and removal | A possible receiver keeps the claim. A stale inspection cannot authorize a takeover. Recovery changes only the affected work. Ended siblings stay ended. |
| [Drafts](Drafts.tla) | Six guest submissions, two pending slots, four history slots | Every unresolved submission stays reviewable. A refused enqueue restores the pending entry. Oversized requests cannot be clipped and sent. Queued and dismissed submissions stay disjoint. |
| [Revisions](Revisions.tla) | Four request ids, two retained revisions, one writer at a time | An acknowledged edit survives a crash. Replays keep their sequence. An expired request cannot execute. Recovery settles an intent against the durable room. |

All models allow repeated transitions, including crashes where modeled. Weak
fairness applies only to recovery or finishing an enqueue attempt when it stays
enabled. No client, agent or disk is assumed to eventually respond. Absent
operations, rejected requests and retries with no observable effect can stutter.

## How these correspond to Yink

- [compare.ts](compare.ts) reads the request graph emitted by TLC and exercises
  [BoardEvents](../src/server/board_events.ts) on fresh simulated disks. From
  each projected state it tries all adapter operations and compares the sets of
  successor states in both directions. The current model has 53 states and 185
  distinct edges. Parallel actions with the same endpoints count once. This
  compares one representative history per state. It does not check payloads or
  prove that every history with the same projection behaves identically.
- The adapter separates a registry commit from journal recovery. The actual
  [registry tests](../src/server/interruption.test.ts) exercise all 20 exposed
  phase, draft, question and interruption combinations through the real
  assignment and membership methods. They also crash after registry rename.
  [Request replay](../src/server/request_replay.test.ts) covers saved retired
  requests. [Member claims](../tests/member_claims.test.ts) covers frame drops
  and reconnection. Claims abstracts the inspection digest as current or stale,
  does not model routing preferences and covers one ownership change per run.
- [Guest retention](../src/server/draft_retention.test.ts) checks the real
  capacity. [Multiplayer](../src/server/multiplayer_security.test.ts) exercises
  approval, complete Unicode text, selection bounds, a failed journal write
  and a retry. Drafts abstracts whether the composed request fits and assumes
  synchronous enqueue success or refusal in a live room. Room eviction and
  process death lose this in-memory history.
- [Native edits](../src/server/native_scene.test.ts) and the existing
  [simulator](../src/simulation/simulator.ts) exercise real records and faults.
  Revisions covers serialized appends of unique records, stable request ids
  and bases, atomic file replacement and unambiguous recovery evidence. It
  excludes concurrent record replacement, deletes, undo, schema validation
  and id reuse with different content.

These are finite checks. The code can still diverge from its model. When changing
a rule, update the corresponding actions, property and implementation test.
For a new model add a small configuration and a `check` call in
[verify.sh](verify.sh). Include a deliberately broken rule to show the property
can catch the fault. Keep the checker out of the regular test path.
