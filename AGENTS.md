# Working on Yink

- [Tiger Style](TIGER_STYLE.md) is the house style. Use judgment; it is not a checklist.
- Never write code comments, in any language. Say it with names, types, assertions and tests.
  The `# /// script` package list at the top of a tool is not a comment: uv runs by it.
- For new features, model the transitions in [TLA+](formal/README.md) and check them with TLC first.
- When a bug escapes, add a regression test at the boundary that missed it. For visual bugs, look at
  the rendered board.
- Keep the interface text-minimal; icon-only controls get accessible names.
- Design: the Paper file "Yink design system" is the design system (Foundations, Components,
  Screens); each component links to the code that draws it, listed in
  `src/client/design_components.json`. [DESIGN.md](DESIGN.md) holds the rules and tokens. Read
  both before you design or build anything a person sees: its parts and tokens only, never a raw
  colour, corner, typeface or size. Add what is missing to the system, in Paper and the code in
  one change, and leave no page, artboard or copy of your own behind.
- Keep this file and agent memory small.

## Test

- Before you hand in any change, run `bun run check`: types, style and the tests beside your edit,
  in seconds. It prints only what failed.

Agents share one computer, so the whole gate runs on GitHub, not here.

- For [fast checks](tests/guards.md) on turns, gestures, reads or approvals, use `bun run quick`.
  For the isolated phone controls, use `bun run quick:controls`. Neither needs a board build.
- `bun run affected` adds nearby tests and an incremental typecheck for code changes.
  Use `--plan` to see the list first.
- While you work, run only the tests of what you changed: `bun test <file>`,
  `bunx playwright test tests/<journey>.e2e.ts` (after `bun run build`), `bun run typecheck`.
- `bun run format` wraps the lines over 100 columns, and only those. Run it before you commit.
- On a committed branch, `bun run gate` runs fast local checks, pushes and waits. Every branch push
  runs Linux units (without simulation), typecheck and build. A branch on a passing main commit can
  narrow independent edits. Screen changes keep all Chromium journeys, speed checks and the
  simulation. Shared or unknown inputs run every Linux job (see [selection](tests/guards.md)).
  It prints failures and exits 0 only when all selected jobs passed. Merge only what passed.
- Main runs the five Mac WebKit shards (shard 5 also runs macOS OS-sensitive unit tests), one run
  at a time: commits pushed while one runs are tested together, as the newest. Fast-forwarding a
  branch commit whose Linux jobs already passed against the exact previous main commit skips the
  redundant Linux jobs on main; direct pushes, merges and releases run everything. After a push to
  main, `bun run gate main` says how main stands. Check it before you say you are done, and tell
  the person when main is failing; when a run that held several commits fails, find which it was.
- A Mac for a branch, only when chasing what fails on a Mac:
  `gh workflow run gate.yml --ref <branch> -f mac=true`.
- Wait for a run with `bun run gate`, not `gh run watch`: every agent shares one GitHub account's
  5,000 requests an hour, and `watch` asks every three seconds.
- Do not run the whole unit suite or every journey here. Browser runs wait on
  `tests/browser_queue.ts`, so one heavy run holds others up.

```
bun test <file>
bun run typecheck
bun run gate            # this branch on GitHub, Linux's tests
bun run gate main       # how main stands
```

The simulation runs all of Yink in memory: its server, commands, agents, pages and network. On
GitHub it makes the same few chosen runs for every commit. It is red when something new goes wrong
in two of them, and prints the command that makes such a run again:
`bun src/simulation/main.ts --seed <seed>` shows all that happened in it, and `--cut` finds the few
steps it needs. A run changes with Yink and with the simulation's own steps, so replay it on the
commit that failed. Always new runs are for idle computers: `bun run simulate --seconds 3600`.

The chosen runs are to reach about 80 % of Yink's own statements. Below 78 % the gate warns, and
stops no change. Never lower that mark. New code is reached by what people, devices and agents really
do with it, in `src/simulation/steps`, never by a step made only to raise the number. Where the runs
lost their worth, choose them anew with the two commands the warning prints: together the new ones
take no longer than those they replace.

Use temporary board data for tests.
A cold host needs `bunx playwright install chromium --only-shell`.
The Linux VM holds 6 GB while it runs: `limactl stop tsl` when your Linux run is done.

## Flags

A feature still in doubt is behind a flag: one line in `src/shared/features.ts` naming its routes,
commands and places. It is closed at the four gates named there, never by a check at each use.

- Put something new a person would see or use behind a flag, off, until they say it is finished,
  and say so in your answer. No flag for fixes, refactors or changes to what already exists.
- Only the person's word switches a flag on for everyone, or ends it: kept (take the line away)
  or dropped (take the line, and the code the failing build then points to).
- `yink feature-list` says how each stands; tell the person of one past its day.
  `feature-on` and `feature-off --name <feature>` switch this computer only.
- Each flag has a journey that switches it off and finds nothing of it.

## Release

`bun run release patch|minor|major` (`--dry-run` shows what it would be) puts the number on main,
waits for the whole gate to pass on it, then pushes the tag `v<version>` with its notes, which
GitHub builds and publishes as what https://yink.app/install installs. A commit the gate
did not pass is never released.

You decide whether to release, once your work is on main and `bun run gate main` passes:

- patch, now, when you fixed what someone installing today would meet: an install that fails,
  lost data, a security hole, a board that does not start. Add `--urgent` when one went out today.
- minor, when something the person asked for is finished, works end to end, and they have said
  it is done.
- Not for work in progress, refactors, tests, docs, or anything behind an unfinished feature.
- Never major without the person's word.
- One release a day: the command refuses a second unless it is `--urgent`.

Tell the person what you released and why, in one line.

A handshake server serves only builds of ours (release.yml publishes each push's); a Mac running
a build of its own puts it in the handshake server's store with
`bun src/relay/app_publish.ts dist --store`.
