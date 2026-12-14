# Journey guards

For fast feedback while editing, run:

```sh
bun test tests/guards.test.ts tests/guard_page.test.ts src/dev/board_speed.test.ts
```

This runs the chat reader with the simulator's clock and a stalled transport, replays
network events through the request counter and feeds the browser probe synthetic frames,
bytes and input. It exercises both sides of the limits without sleeping. It also checks
that each journey uses the fixture.

## In the browser

Import `test` from `./journey`. Every context a journey creates, including a separate
phone profile, gets the same checks. No extra page, navigation or screenshot is needed.
The runner checks its counters once on teardown. Documents report their first violation
as it happens so a reload or an explicit close cannot erase it.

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

Main and full gates changing client or server inputs run the
[latency sampler](board_latency.md) in its own Linux job. It uses
the same browser and probes for both builds. A branch compares with main. A push to main
compares with the previous tip. A possible slowdown repeats just the affected cases in
reverse order. The faster candidate sample must still exceed the slower baseline by
both 40% and 200 ms to fail. For bytes the thresholds are 15% and 16 KiB. Missing or
duplicate samples fail. The job summary lists both measurements and each limit.
