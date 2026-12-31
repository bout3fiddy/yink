# Fast checks and journey guards

Start with the smallest check that can fail for the change. Keep the end-to-end journey
when the bug involves a real device, browser, transport, restart or their interaction.

```sh
bun run quick
bun run quick:controls
```

The first command needs Bun and the installed dependencies. It runs the same files as
the first step of each GitHub unit job. Each can also run alone with `bun test <file>`.

| Where to put a regression | What runs |
|---|---|
| `tests/transitions.test.ts` | All orderings of short event sequences against the production gesture, read and agent code. A failure prints the order to replay. |
| `tests/services.test.ts` | A real temporary board, HTTP listener and SQLite writer. Lose an approval receipt, retry during a write lock, restart and try revoked credentials. |
| `tests/guards.test.ts` and `tests/guard_page.test.ts` | The chat reader on the simulator clock, a stalled transport, request accounting and synthetic frames, bytes and inputs. |
| `tests/components.e2e.ts` | The second command mounts production React and CSS with fixture replies. Chromium checks hit targets, recovering a composer and keeping an answer visible. |

The controls use the ordinary browser queue. To check the same controls in WebKit, run
`bunx playwright test tests/components.e2e.ts --project webkit`. Neither command starts
the installed board or needs a build. A temporary loopback server serves only the
in-memory script, CSS and fonts. Each page keeps its own fixture replies and storage.
This keeps large inline bodies out of traces, which could stall on Node 26. To check
the recorded steps and screenshots too, use `bun run quick:controls --trace on`.

On GitHub one Chromium shard runs the controls first. WebKit runs them with the rest of
its journeys. The planner assigns each test once per selected engine. `bun run gate`
prints these early results as it polls GitHub. Only its final exit code determines
whether the commit passed. A changed or unknown file still follows the scope rules in
`src/dev/gate_scope.ts`. Check the planner and speed comparison with
`bun test src/dev/gate_scope.test.ts src/dev/gate_shards.test.ts src/dev/board_speed.test.ts`.

## Branch selection

While editing, `bun run affected --plan` shows the local checks and an estimate of
the branch plan. It names slower units left to CI and any browser files found by
edits or imports. Browsers can load other code at runtime, so that list is only
a starting point. `bun run affected` runs style, quick and up to eight nearby unit
files for the branch, plus the Chromium controls for client or component edits.
It adds up to eight nearby files for the current edit and runs duplicates once.
The current edit includes staged, unstaged and untracked files. On a clean branch
it is the latest commit. Only paths in the branch diff can add checks this way.
`bun run check` is the shortest: types, style, the tests beside the current edit and up to
eight nearby ones, all at once. It needs no remote and prints only failures.
`bun run gate` runs the non-browser part on the committed branch. It
checks again for edits or a changed branch before pushing the commit it checked.
Except for Markdown-only edits, both commands typecheck the project alongside
the tests. `bun run typecheck` saves its dependency graph in `tmp/gate.tsbuildinfo`
for the next edit in this worktree, and uses two checkers to hold less memory.
GitHub caches incremental typecheck state separately per OS.
The import walk helps find quick failures. It cannot see every file read or
subprocess and never removes a CI check.
Quick checks and the local unit selection reject `.only`, just as GitHub does.

The scope job compares the entire push with the current main tip. A branch can use the
smaller plans only if that exact tip is its merge base and its push gate succeeded.
Every Linux plan includes non-simulation unit files, typecheck and build. Combine
changes by taking their union. A screen edit always includes the site's journey too.

| Modified inputs | Additional Linux work |
|---|---|
| Recognised Markdown or standalone unit tests (except `simulation.test.ts`) | None |
| Landing page, docs site or an independent browser file | Each affected Chromium file in full, up to four |
| Screen code | All Chromium journeys, all three speed comparisons and the simulation |
| Simulation, server or handshake inputs, media, shared helpers, gate code, configuration or anything unknown | All Linux jobs, including Rust, handshake and the simulation |

Additions, deletions, renames, file type changes, no diff, a stale base or missing
verification select the full gate. The unit job also builds the simulation and handshake
entry points in memory and checks that every local input takes the full path.
On main, if the exact pushed commit already passed its Linux jobs on a branch against
the exact previous main commit, main skips the redundant Linux jobs (`Main plan mac-only`)
and runs only the Mac suite; direct pushes, merges, releases and manual runs run every
Linux and Mac job. Mac coverage stays on main and on explicit Mac runs. Chromium splits
its files over twelve Linux machines on branches and ten on main. Each keeps two workers.
WebKit splits its files over five Macs, one worker each—all five GitHub lends at once—with
shard 5 running macOS OS-sensitive unit tests ahead of its lighter WebKit slice.
A release must have a successful full main push at the tag's commit.
The run summary shows the plan, reason and base. The CLI compares the plan in the
scope step with the jobs that passed. An unreadable plan requires all Linux jobs.
During the wait, a failure links straight to its job. In Chromium and WebKit
the journey reporter sends the first unexpected test through a pipe. The step fails and
the next step names the file and line while it waits for the same process to
finish every other case and save its traces. The CLI shows the location on its
next poll, then the errors as each failed job finishes. While work is running it
checks the jobs every ten seconds and asks GitHub to send only changed responses.
It counts jobs as they pass, reads the whole run at the end and checks once more
for late logs. Only the complete run and the required jobs can establish a pass.
The timing line separates elapsed time including the queue, the span from first
job start to last finish, and summed runner seconds across parallel jobs.
It excludes skipped jobs and omits the line for reruns or incomplete timestamps.

## In the browser

Import `test` from `./journey`. Every context a journey creates, including a separate
phone profile, gets the same checks. No extra page, navigation or screenshot is needed.
The runner checks its counters once on teardown. Documents report their first violation
as it happens so a reload or an explicit close cannot erase it.

Each worker records the process IDs returned by `start_disposable`. Every one must
be gone at teardown, even if the journey already removed the board's directory.

- One window may start 16 API requests in a burst. Only two may still hold HTTP
  connections after 750 ms. Two windows then leave two of six free. Requests sharing
  a WebSocket or direct channel count towards the burst limit and have separate
  lifetimes. They leave the HTTP pool free.
- A screen's reads have 250 ms to settle after a switch. Follow, the board list, feature
  discovery and device identity live across screens. Writes can finish. The Home journey
  also checks that closing an ask cancels the exact chat reads it stalled.
- A visible frame gap or long task over 900 ms during navigation or interaction fails.
  Watch through a drag and for 2.5 seconds after input to include deferred preview work.
- Opening a drawing may download 384 KiB on the paired line or 3 MiB locally. A local
  WebSocket reports expanded messages. Count API response bodies too, excluding the app
  bundle and fonts. The paired meter counts both WebRTC channels before decoding. A tap on
  a loading placeholder does not end an open.

A test that must violate one budget can declare a single `except` option with `check`
and a nonempty `reason`. The reason goes into the test report. There are no exceptions
in the standard scenarios.

```sh
bun run build
bunx playwright test tests/real_setup.e2e.ts --project chromium -g 'two desktops'
bunx playwright test tests/real_setup.e2e.ts --project webkit -g 'two desktops'
bunx playwright test tests/faults.e2e.ts --project chromium -g 'stalled reads'
```

The two desktops share a browser profile. A phone pairs over the local handshake and
receives ordered WebRTC data at 2 MiB/s with 35 ms of delay. CDP shapes Chromium's
handshake traffic. In WebKit the stand-in delays it. The temporary host uses the
latency archive with 1,200 text shapes on ten pages, two generated images and a short
video. The current thumbnail must arrive within three exports. Closing Pages must stop
new exports. A real stroke must reach both desktops.

The fault journeys hold individual requests, restart a temporary host, check retries
against the agent's inbox and shift the Home list under a stationary finger. The linked
board journeys start clean hosts and profiles. The end-to-end board journeys also
exercise the full pairing, QR decoding and draft reload path in both engines.

## Comparing revisions

Main, full gates and screen edits run the
[latency sampler](board_latency.md) in two parallel Linux jobs. Each uses
the same browser and probes for both builds. A branch compares with main. A push to main
compares with the previous tip. A possible slowdown repeats just the affected cases in
reverse order. The faster candidate sample must still exceed the slower baseline by
both 40% and 200 ms to fail. For bytes the thresholds are 15% and 16 KiB. Missing or
duplicate samples fail. The job summary lists both measurements and each limit.
