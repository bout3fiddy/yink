# Board latency

Start in a worktree with dependencies installed. Pick one symptom or run the set.

```sh
bun run latency away
BOARD_LINE_SWEEP=1 bun run latency away
bun run latency rtc --repeat-each=4
bun run latency setup --profile --project=webkit
bun run latency media --project=webkit
bun run latency keeper --profile --project=webkit
bun run latency pages --project=webkit
bun run latency reopen
bun run latency switch --profile --project=chromium
bun run latency stage --profile --project=webkit
bun run latency follow
bun run latency linked --profile
bun run latency slow --project=chromium
bun run latency pixels --project=webkit
bun run latency all --repeat-each=2
bun run latency report
```

The command builds, takes the machine's browser turn, and starts temporary loopback boards.
All text and screenshots come from a seed. Nothing in a normal app session records timings,
opens a debug port or sends a board to the benchmark. The probes are injected only in the
test contexts. The real-board journeys and full pixel comparison stay out of routine CI.

| Symptom | Run | Read first |
| --- | --- | --- |
| A phone waits away from home | `away` | `live_bytes`, `to_open_ms`, `after_open_ms`, `to_paint_ms` |
| Drawing during a transfer | [rtc](#rust-peer) | `ink_ms`, `ack_ms`, `transfer_ms`, `cpu_ms` |
| The Mac stalls while idle | `keeper` | `gap_ms`, `kept_by_mac_ms`, `archive-keeper.gaps.json` |
| Picture and video requests wait together | `media` | `media-*` steps and the request guard |
| Drawing stalls after Pages | `setup` | `before_gap_ms`, `pages-to-stroke.gaps.json` |
| The list shows empty cards | `pages` | `kept_by_mac_ms`, `list_ms`, `first_ms`, `all_ms` |
| The list is slow after time away | `reopen` | `shot_reads`, `first_ms`, `all_ms` |
| Changing boards or returning Home | `switch`, `local` | `ready_ms`, `pictures_ms`, `cards_ms` |
| A desktop freezes after opening | `stage` | `before_gap_ms`, `after_gap_ms`, `upload_ms` |
| The desktop trails a phone | `follow` | `stage_ms` and `phone_ms` from the same press, `gap_ms` |
| A paired gate gap on the six smaller boards | `linked` | `stage_gap_ms` and `gap_at_ms` |
| The gap appears only on a slow CPU | `slow` | Compare the eight labels with the 720 labels |
| The exported drawing looks wrong | `pixels` | `overview.png`, image size and differing pixels |

`all` runs away, pages, switch, stage and follow. `local` uses HTTP on the phone.
Use `setup` for two desktops and the phone on the same board. In its JSON,
`stage_ms` and `draw_ms` are the two desktops measured from the phone's press.
For each, add the three intervals ending at its socket, first reply and
visible drawing. For the pen window these are `draw_sync_ms`,
`draw_to_message_ms` and `draw_to_paint_ms`. Replace `draw_` with `stage_` for
the presentation. Both frame gaps cover the switch until all screens report.
Each board turn has a distinct step number. The final segment opens Pages on
a board with photos and video, dismisses it and draws on the phone.
`media` repeats that setup with a 900 ms delay on just the phone's media
reads. It checks that both types of media were requested and the stroke
appeared on all three screens. Both the delay and profiling stay on demand.
A failed stroke prints each test screen's tool, current page and stroke
counts on the page and in the whole store.
`switch` includes the cold list without a Mac and a return after another board.
`pages` waits for the Mac to finish, then checks the phone drew no previews of its own.
On a picker stall, `gap_at_ms` and `loaded_before_gap` locate it relative to the pictures.
A long task in Chromium helps distinguish busy JavaScript from a gap between frames.
During an interaction the journey guard samples a timer every 100 ms. Its failure
line reports the largest gap between timer or frame callbacks during that frame,
the last input type, its age, its element tag and focus. Pages are numbered in opening
order across contexts so an owner and a guest at the same path can be distinguished.
Input age includes time waiting for the event to reach the page. A late frame with regular timer
callbacks suggests delayed paint. A late timer too can mean a blocked or suspended
page. Both still fail at the same frame limit.

The on-demand list check counts `shot_reads` and measures the last request start
(`shot_last_start_ms`), longest wait for response headers (`shot_head_max_ms`),
longest body read (`shot_body_max_ms`) and time the last image arrived (`shot_done_ms`).
Times are relative to the press except the two maximum durations. Compare the
last arrival to `all_ms` to see how much time remained before display. The probe
observes the existing requests and reads no extra bytes. It stores no addresses.

Save `test-results/latency.json` before the next browser run. When another run is using
this same worktree, Playwright prints its separate `test-results/queued-<pid>` directory.
The report separates successful samples from failed journeys. Keep engine, repeat,
board and first/return separate. Times are ms.
Run `bun run latency report` to print CSV for the latest run. To collect a tail
without occupying the whole browser queue for twenty visits, take short turns.
Use a fresh directory per build and keep the Mac, network and fixture fixed.

```sh
runs=$(mktemp -d)
for i in {1..10}; do
  bun run latency switch --repeat-each=2 || break
  cp test-results/latency.json "$runs/switch-$i.json" || break
done
bun run latency report "$runs"/*.json
```

The report gives sample count, nearest-rank p50, p95 and maximum for each
browser, visit and duration. It leaves p95 blank below 20 visits. It refuses
profiled or failed runs, repeated paths and different application bundle stamps.
A stamp checks the built entry file. Record the server revision separately.
Reports predating the stamp can still be compared with one another.
Do not mix machines or changing test conditions in one distribution.

The first visible drawing is the end of `ready_ms`. Time to socket, socket to first message
and first message to visible drawing sum to that number. The last phase includes decoding.
The real visits count completed browser loads of canvas pictures, including cache hits.
Compare `picture_reads` with `picture_urls` for repeated loads and `picture_fetches` for
the exporter's requests. `picture_peak` is the maximum overlap of nonzero durations in
Resource Timing. An HTTP export could start 14 picture loads alongside three background
reads. The canvas now holds slots through a paint so the SDK can take each file before
the next group starts. Two Chromium trials measured 3–4 simultaneous picture requests
across six visits in a separate Playwright request trace. The gate includes other routes.

The stage's first visit also waits for its image upload. A return can reuse a current image.

Use `--profile` on any timing case to locate the cost. The three following cases
write separate files for the phone and the stage on every visit. In `follow`,
the desktop may still be exporting the previous page when the phone moves.
In `linked` it waits for the image upload on each visit, as in the gate.
Both report the longest desktop gap's start relative to the phone press.
A negative `gap_at_ms` means it started while navigating to the board switch.
Compare it with `stage_ms` to distinguish opening from later work.
The `follow` JSON splits the desktop time at its own socket and first
message. A slow `stage_sync_ms` includes the phone sending the change,
the stage hearing it and leaving the old drawing. `stage_to_message_ms`
is the initial sync wait. Look at `stage_to_paint_ms` for the work of
bringing the new drawing to the screen. All three add up to `stage_ms`.

`slow` runs the first two linked boards with sevenfold CPU slowdown on both
Chromium test pages. The eight labels are a control. Check whether both
screens and both boards slowed together. The normal gap limit still applies.
This stress test is on demand and is separate from `all` and the gate.

Chromium writes
`.cpuprofile` files for the DevTools Performance panel. WebKit writes `.gaps.json` with the
slow calls inside each gap. Each frame closes its own sample. Calls that
start on the same clock tick as that frame belong to the next sample.
Calls can nest, so their times overlap. Profiled builds are
unminified and instrumented. Compare speeds with the regular build on the same machine.

For a slow unprepared list, use `bun run latency switch --profile`.
Read `pages-first.calls.json` and `pages-return.calls.json` alongside the gaps
or the CPU profile. They sum even the calls too short to show up on their own.
`measure` covers masked shape bounds, `text` the SDK's plain text getters on
labels, arrows and boxes, `svg` SVG serialization and `image` the SDK's full
image operation. The synchronous portion is time before a method returns.
The total includes waiting for the promise. These overlap. A missing key
means the method was not called. Layered images bypass the SDK's final
`toImage` and `getSvgString` methods.

For the original smaller fixtures, including simultaneous windows, run

```sh
bun run build
BOARD_LATENCY=1 bunx playwright test tests/board_latency.e2e.ts -g 'two windows'
```

The gate compares those smaller fixtures in two concurrent Chromium jobs. One measures
the presentation and status reads. The other measures local and paired opens and Follow.
Both use the same main commit. Each runs main and the candidate on the same machine,
one after the other. A relative regression repeats in reverse order on that machine.
An absolute budget violation fails immediately. All 21 measurements are required.
A status read with two presentation windows and a byte budget on a paired phone also
run in ordinary journeys. The remaining measurements below record specific revisions.

## What the numbers cover

- The two 390 × 844 touch screens open the same synthetic boards, once over local HTTP
  and once over WebRTC through a local stand-in for the handshake service. The desktop
  presents at 1440 × 900. Each starts in a fresh browser context. First and return
  mean separate visits in that context. The return still has to sync.
- `line_ms` and `shell_ms` run from navigation to the paired connection opening and
  the first Home list or presentation controls. Then the clock starts at pointer down
  on a board link. `sync_ms` measures until socket creation and `message_ms` until
  its first incoming message. `ready_ms` ends on the first frame with the expected
  page's text in view, a mounted editor control and the preview gone.
- `before_gap_ms` and `after_gap_ms` are the longest gaps between animation frames.
  The probe stays for 0.5 s on the phone. On the desktop it stays for 1.5 s and until
  the presentation has sent its image of the drawing (`upload_ms`, from the tap), or
  4 s when none is due, so an image drawn later still counts. `live_bytes` and
  `board_bytes` count incoming data channel payloads during that interval, including
  background traffic and excluding transport overhead.
- The Follow case opens both screens at once. It uses their shared machine clock
  to time the phone tap to the drawing on each screen. The desktop can show
  the page before the paired phone finishes receiving it. `stage_gap_ms` is the
  desktop's longest gap between frames from the tap through the upload of
  that board's preview.
- The Pages test times the list, the first loaded thumbnail and all ten loaded
  thumbnails from the tap. The last number includes work while the menu is usable.
- The presentation tests send one uncached status request once Follow, chat and
  recording have subscribed. Leaving a board must cancel the old subscriptions.
  `queued_ms` covers the time before the browser sends it, including connection setup.
  `first_byte_ms` runs from sending it until the response starts. A delayed status
  read demonstrates contention for other HTTP requests. It does not time the canvas.

## Held questions on one connection

Fixed on `perf/requests`. Each page now asks its held questions (Chat, Follow, todos,
the recording and its view) over one WebSocket, `/api/held` (`src/client/held_fetch.ts`,
`src/server/http_held.ts`). WebSockets do not count against the six HTTP/1.1 connections,
so any number of windows hold six sockets' worth of questions on one each. The board makes
each question into the request it would have been, with the page's cookie and address,
and answers it through the same gate and routes. Departure gives each question up: the
recording watch, take views, Home's latest and linked boards now abort their fetch.

Only a page at a plain http address keeps one: at home or on the Mac. Over https the page
goes by the handshake server or Tailscale's front, both HTTP/2, or by its direct line, and
all of them carry many requests on one connection, so it asks plainly. The board also refuses
the socket from its handshake listener, so the handshake server's 64 streams and their
credit stay the only bound on what it carries. A board from before this change, a guest, or
a device over its cap refuses the socket. The page then asks plainly and tries again after
30 s, then twice as long each time, up to 10 min.

Bounds: a paired device keeps 4 held sockets and the Mac 32. A forgotten device has them
closed with its drawing. Held questions wait in a budget of 1024 apart from the 2048 other
requests share, so they never crowd out page loads, agent calls or drawings. Only questions
that wait for a change are carried: chat and takes with `wait=1`, follow and to-dos with
`since`. An answer is read no further than 8 MiB and sent uncompressed. A page that leaves
8 MiB unread, or has an answer dropped, is let go with 1013 and asks again.

| Status read, ms | Chromium | WebKit |
| --- | ---: | ---: |
| Two windows, before | 5485, 5500 | 5438, 5443 |
| Two windows, after | 2, 1 | 2, 1 |
| Three windows, after | 2, 1 | 3, 1 |
| Four quick switches, before | 5298, 4780 | 4738, 4741 |
| Four quick switches, after | 1, 1 | 2, 3 |

The following desktop, from a phone tap on the short ten-page board, two runs each:
Chromium 1905 and 102 before, 118 and 135 after; WebKit 197 and 187 before, 193 and 184
after. The 1.9 s was the recording request left behind by the previous board.

## Findings on 9e02d83

One Apple silicon Mac, Bun 1.3.5, Playwright 1.57.0. Times are in milliseconds.
These samples exclude a physical phone, Wi-Fi and the deployed handshake service.

### Desktop HTTP requests

| Chromium, two visible presentation windows | One window | Both | Back to one |
| --- | ---: | ---: | ---: |
| 7a4a6c6, parent of the Follow change | 3 | 2 | 3 |
| 2384fd2, Follow enabled by default | 3 | 5463 | 2 |
| 9e02d83 | 4 | 5480 | 3 |

Each window keeps Chat, Follow and the current recording open as long polls for up
to eight seconds. Together they occupy six HTTP/1.1 connections. Chromium spent
5479 ms waiting to send and 1 ms waiting for the first byte. WebKit reproduced it
at 5443 ms total. Switching Follow off only on a temporary host reduced the
two-window time to 3.4 ms.

Four quick switches in one window also left **five** recording requests pending.
The status read took 4888 ms in Chromium and 4722 ms in WebKit.
`TakeWatch.start` in `src/client/talk_watch.tsx` stops the loop on departure but
leaves the current fetch alive. Cancelling that fetch on departure in a trial
build cut a 5912 ms read to 3.5 and 3.2 ms across two runs. Fix that lifetime first.
Two active windows will still need fewer concurrent polls, for example by sharing
the Follow subscription across windows. The unit test in `talk_watch.test.ts`
checks the signals of both watches synchronously. It failed on this build and
passes with the fix above.

### Desktop frame stalls

On 720 text shapes, Chromium showed the drawing in 232 ms and then missed frames
for 1021 ms. The return gap was 37 ms. WebKit recorded a 1267 ms first gap.
I also reproduced the pause on v1.4.0.
`stage_mount.ts` schedules the drawing export after two frames and 300 ms of rest.
A CPU profile placed most of the pause in tldraw's SVG export reading computed
styles for text. Bypassing `upload_start` in a trial build reduced the gap to 32 ms.
Keep the preview and its hash checks when moving that work off the interaction path.

### Following a phone tap

In the two-screen test, the fifth board is the short ten-page board. From the
same tap, the phone took 166 ms in Chromium and 242 ms in WebKit. The following
desktop took over a second. I repeated this sequence twice per experimental build.

| Desktop time from tap | Chromium | WebKit |
| --- | ---: | ---: |
| Unmodified | 1309 | 1301 |
| Cancel the old recording request | 208, 198 | 1327, 1279 |
| Also bypass automatic preview generation | 197, 212 | 245, 248 |

Run this sequence with `-g 'paired phone with following stage' --repeat-each=2`.
The cost varies with the previous page and the timing of the switch. Treat these
as observations for this sequence. Removing previews would break other workflows.

### Paired board opens

| Chromium, 120 visible labels | Incoming live bytes | Paired first | Paired return | Local first |
| --- | ---: | ---: | ---: | ---: |
| One page | 51,439 | 88 | 90 | 87 |
| Ten pages | 501,482 | 160 | 162 | 106 |
| Same ten pages with long notes on the other nine | 2,323,389 | 446 | 391 | 137 |

Phone-sized WebKit took 218 ms for the short ten-page board and 455 ms for
the longer one. The first sync includes the other pages. In Chromium, extra text
outside the visible page delayed the first message from 120 to 382 ms. A temporary gzip experiment on the
short ten-page fixture reduced the live payload to about 27 KB and the first open
from 200 to 118 ms in a separate run. The data is unusually repetitive. A real
change needs ordered delivery, compatible peers and bounds on decoded size.

`PageThumbs.drain` in `src/client/page_thumbs.ts` exports every page in sequence.
On phone-sized WebKit the list appeared in 29 ms, the first image in 628 ms and
all ten in 5498 ms. Reopening with cached images took 5 ms. Prioritize visible
thumbnails and stop unnecessary exports when the list closes.

The trial changes isolate costs. Only the tests and measurements are included here.

## Rendering fixes on perf/render

The same Mac, before (3895661, whose app is 9e02d83's) and after, on the production
build, with the probes above. Times are in milliseconds; two runs are given where
they were repeated.

What changed:

- The stage draws its image of the drawing once nobody has touched the Mac, no
  stroke has arrived and the board has been open for 1 s (`src/client/page_quiet.ts`),
  and at most 1.5 s after the drawing rests, so a fetch waiting up to 3 s still finds
  it. The uploader reads the drawing only after that wait, so strokes heard during it
  are in the same image and its hash.
- The build has tldraw read computed styles as plain strings rather than through the
  typed object model (`vite.config.ts`). Style reads took a quarter of the time in
  Chromium and half in WebKit. The image was identical to the pixel in Chromium and
  within run-to-run noise in WebKit, on a page with rich text, lists, task lists, geo
  shapes, notes, a frame, a line and a labelled arrow.
- The export reads those styles in turns of about 8 ms, with turns of its own around
  fetching the resources they name.
- On a shown stage a worker makes the PNG (`src/client/canvas_blob_worker.ts`).
  WebKit made it on the main thread, 0.4 s for the dense image.
- The list of pages draws the thumbnails in view first, then the rest in the list's
  order, one at a time with a turn between, and stops when the list closes.

| Desktop, first visit, `after_gap_ms` | Chromium before | after | WebKit before | after |
| --- | ---: | ---: | ---: | ---: |
| 720 labels | 1073, 1061 | 104 | 1313, 1344 | 182 |
| 120 labels, four boards | 186 to 192 | 26 to 28 | 218 to 240 | 31 to 36 |
| A few shapes | 29 | 25 | 45 | 26 |

The dense image now arrives 2.0 s after the tap in Chromium (1.8 before) and 2.6 s
in WebKit (2.5). On the small board WebKit's arrives at 1.4 s rather than 0.7 s.

| Following a phone, desktop `stage_gap_ms` | Chromium before | after | WebKit before | after |
| --- | ---: | ---: | ---: | ---: |
| 720 labels | 1203, 1069 | 154, 155 | 1361, 1388 | 180, 198 |
| The other five boards | 27 to 217 | 26 to 63 | 39 to 334 | 19 to 95 |

The desktop shows the board in about the same time as before (dense: 198 to 207
before, 210 to 216 after in Chromium; 409 to 419 and 380 to 414 in WebKit). A
second or more to show the fifth board still comes and goes between runs: once in
three after the change in Chromium, at 1602. The open requests above hold it up too.

| Pages, ten on the phone, first open | Chromium before | after | WebKit before | after |
| --- | ---: | ---: | ---: | ---: |
| Longest frame gap | 200 | 52 | 251 | 41 |
| First thumbnail | 291 | 206 | 610 | 544 |
| All ten | 2629 | 1722 | 5531 | 4595 |

The test now fails a desktop gap of 600 or more, on a first visit or following a
phone, and a gap of 150 or more while the list of pages opens.

Still on the main thread, none of them yet worth a change:

- The export's last step, font faces, embedded styles and the SVG text, is one task:
  100 to 170 ms on the dense board, the rest of its gap above.
- A dense board's first canvas render, about 165 ms for 720 labels, in tldraw's
  layout and text measurement.
- The phone's longest task opening the ten-page board in Chromium was 88 ms, the same
  render.
  Merging the first sync was 13 ms.
- Building tldraw's schema, about 60 ms once at start.
- The 120-label one-page board's image reaches the server 3.2 s after the tap, before
  and after. Not looked into.

## Paired opens away

Run `BOARD_LATENCY=1 bunx playwright test tests/paired_open.e2e.ts --repeat-each=2` after
`bun run build`. The always-on check measures bytes, verifies the newest drawing is visible,
waits for the remaining pages to reach the store and checks for unused pattern tiles. The longer cases visit
twice and measure the first visible frame. They use a 390 × 844 phone, production assets,
a disposable board with ten synthetic pages and the loopback handshake. The cellular
fixture schedules the WebRTC channels together at 4 Mbit/s down and 70 ms round trip.
It does not model loss, a physical phone, or the public handshake service.

Milliseconds on the same Mac, two runs per engine, starting at 579086dc. The device sees
its last page first. A missing choice opens the newest page. The remaining records still
arrive, including groups and arrow bindings. The list of pages requests the remaining
batches immediately and waits for the store before drawing previews or allowing deletion.

| Line and visit | Chromium before | Chromium after | WebKit before | WebKit after |
| --- | ---: | ---: | ---: | ---: |
| Cellular first | 3154, 3102 | 459, 460 | 3471, 3345 | 617, 614 |
| Cellular return | 3042, 3048 | 436, 431 | 3110, 3154 | 448, 428 |
| Open first | 375, 376 | 207, 195 | 614, 618 | 378, 372 |

The whole opening cost 1,299,082 bytes before and about 200,540 after. The first message
on cellular arrived in 313–316 ms in Chromium and 362–364 ms in WebKit. Each large
message is compressed independently when the HTTPS client requests gzip and it saves
bytes. The decoder takes 4 KiB input steps. It limits pending bytes and inflated messages
to 32 MiB each and total inflated bytes to 512 MiB per connection. A failed decode ends
that connection. Reconnecting with a partial store requests the whole drawing again.

## Pages, switches and a following desktop on mixed boards

The seeded Atlas and Ledger fixtures contain around 1,600 shapes each. Atlas has eight
pages and 72 generated screenshots. Ledger has five pages with about 1,000 shapes on the
last one. The two visits below used production builds, the same Mac, a 390 × 844 phone
and a 1440 × 900 stage. These are individual samples in milliseconds. The comparison
starts at 579086dc and includes the parallel text and transport work from harness/guards.
The away test uses a separate 1.3 MB fixture, as described above.

| Action | Chromium before | Chromium after | WebKit before | WebKit after |
| --- | ---: | ---: | ---: | ---: |
| Away, first cellular open | 3154, 3102 | 443, 439 | 3471, 3345 | 578, 568 |
| Away, return | 3042, 3048 | 374, 356 | 3110, 3154 | 433, 400 |
| Atlas, first picture with Mac ready | 836, 819 | 39, 45 | 1550, 1606 | 54, 32 |
| Atlas, all eight with Mac ready | 2543, 2501 | 88, 82 | 5551, 5687 | 84, 80 |
| Atlas, all eight before Mac ready | 2543, 2501 | 2560, 2573 | 5551, 5687 | 5793, 5837 |
| Phone switches to Ledger | 413, 395 | 235, 241 | 535, 536 | 293, 278 |
| Desktop follows that switch | 524, 525 | 365, 360 | 1759, 1681 | 531, 538 |
| Desktop opens Ledger | 463, 583 | 385, 379 | 1542, 1535 | 513, 527 |
| Largest frame gap after that paint | 113, 121 | 120, 123 | 2378, 1783 | 405, 430 |

The after columns come from one run of `bun run latency all --repeat-each=2
bun run latency report` on
32ba0e70. All 24 journeys passed. Desktop following is a separate two-window run
measured from the press until the desktop shows Ledger. These are warm pictures on
a cold phone. The Mac had no shared thumbnails before. The stage needed 8.4–8.5 s
in Chromium and 12.4–13.2 s in WebKit to populate the eight-page board while idle.
The phone made zero exports in the prepared case.

Without preparation the phone draws missing pictures locally. A host without this
route, a guest, or a drawing with private views or running scripts uses this path.
It took slightly longer to finish than before. In Chromium the worst frame gap
during that work fell from 116–119 ms to 62 ms. WebKit still paused 485–524 ms.
After switching away and back, the same lists took 74–116 ms and 73–85 ms.

Use `bun run latency switch` to check both `all_ms` and `gap_ms`. First trials
at 1dc63e12 spent 3031–3156 ms on the cold list in Chromium. Posting the next
chunk of SVG style reads at background priority took 2711–2770 ms. Scheduling
cold text bounds the same way brought it to the times above. Where the scheduler
is absent, the page still yields by timer. WebKit spent 451 ms in a single PNG
encode during profiling.

After the image queue began waiting for decoded pixels on zoom and handling hidden
tabs, a second series on eee1d351 ran `follow`, `pages`, `switch` and `stage` with
`--repeat-each=2` separately. All 16 journeys passed. Ledger opened a little later
on the phone in these trials. The cold list still takes longer than the baseline.
Keep both cold and prepared cases when changing how the queue releases an image.

| Action in the second series | Chromium, ms | WebKit, ms |
| --- | ---: | ---: |
| Mac prepares eight pictures | 8365, 8395 | 13280, 13382 |
| First picture with Mac ready | 52, 43 | 38, 55 |
| All eight with Mac ready | 80, 92 | 88, 84 |
| All eight without preparation | 2566, 2651 | 6103, 5829 |
| Phone switches to Ledger | 243, 269 | 325, 322 |
| Desktop follows that switch | 432, 372 | 587, 556 |
| Desktop opens Ledger | 391, 403 | 492, 508 |
| Largest frame gap after that paint | 120, 120 | 449, 369 |

A hidden stage cannot rely on animation frames. The first upload, local picture
slots and WebKit layers share a cancellable yield that also completes on a timer.
Run `bun test src/client/picture_reads.test.ts` to simulate suspended painting,
an overdue frame, cancelled decodes and both engines' queue widths without waiting.

The stage shares a per-editor export queue with the foreground list and the idle keeper.
A document transaction invalidates unfinished work even if Undo restores the original
hash before the next frame. The board keeps only current, bounded PNGs in memory.
Changing boards also ends pending reads, including ones whose socket is still opening.

WebKit paid twice on Ledger. It repainted every letter during a fitted stage update and
then painted the whole SVG in a single canvas read. The stage now isolates the drawing
when zoomed far out on a dense page. For large flat drawings it snapshots the native SVG
once and paints up to four layers, preserving stacking, definitions and dimensions.
The pixel check compared all 628 × 3072 pixels against the native export with zero
differences. The control waits until every thumbnail is ready. In three WebKit tests
two native exports disagreed by one color level on the same seven edge pixels when
one ran during thumbnail generation. The idle export matched the upload exactly.
The first upload in WebKit still took 4.7 s. The first visible frame
and the time an agent can fetch the image are separate measurements.

The follow case switches back while a preview may be running. It caught an old chat
read 338 ms after the turn. Unit tests cover the same transition for every board-scoped
held route during opening, reconnect, a late callback and a stall after the response
headers. A paired read keeps its deadline and board until the last byte. The list of
routes in the tests comes from `src/shared/held.ts`. Follow and to-dos span boards.
Keep the freeze, lifetime, request and byte guards on when collecting these numbers.

The same follow test exposed a second pending read. The Settings dot could still be
asking for an update 274 ms after leaving. Closing the drawer now ends that question
even while the closing animation keeps it mounted. Settings releases its reads too.

On an iPad the drawer can turn into a docked list without closing. With a 2.5 s
delay on the update route, Chromium kept the old request for 1,114 ms after a
board-to-project turn. After tying the pending read to the visit it signalled
abort in 5 ms. Home and the docked list now share one check. The existing
`projects_nested` journey holds the first body open and checks both cancellation
and replacement without a delay. Keep the 250 ms lifetime guard on every route.

On the same trip into Packs, a busy WebKit page could keep a read through
the next render. With the update route held for 920 ms and a 330 ms synthetic
render, the outgoing check signalled abort after 335 ms. With a signal per
visit it aborted in 2 ms, before the next screen created its first element.
The experiment also caught a held to-do read. Both release at the turn now.
Use `use_visit` for reads on a screen, `use_visible_visit` when hiding a
control must also end its reads. The guard checks every journey. The project
journey checks the event order directly without introducing a busy render.

The board measures the mix of shapes before preparing text. Preparing every eligible
short label took 369–393 ms to switch to Ledger in Chromium and 317 ms in WebKit.
The batch remains for pages where at least 200 short visible labels make up at least
half of the first 768 shapes. Rerun both `switch` and `follow` after changing that rule.

## Repeat with Files in the page list

The last paired checks before the Files move used f0a260c6 for the stage and
following desktop and 9661996f for the phone. The only change between them
was a confirmation dialog and its journey. Both include the shared image worker.

| Action | Chromium before | Chromium after | WebKit before | WebKit after |
| --- | ---: | ---: | ---: | ---: |
| First cellular open | 3154, 3102 | 449, 448 | 3471, 3345 | 572, 579 |
| Return | 3042, 3048 | 379, 374 | 3110, 3154 | 433, 412 |
| All eight with Mac ready | 2543, 2501 | 75, 89 | 5551, 5687 | 95, 96 |
| All eight without preparation | 2543, 2501 | 2468, 2485 | 5551, 5687 | 5738, 5791 |
| Phone switches to Ledger | 413, 395 | 242, 236 | 535, 536 | 290, 302 |
| Desktop follows to Ledger | 524, 525 | 361, 399 | 1759, 1681 | 531, 535 |
| Largest pause after stage paint | 113, 121 | 117, 117 | 2378, 1783 | 445, 390 |

Switching to Files now cancels previews just like closing the list. With Files
present at 785b63bc, the first two prepared runs took 1109 and 92 ms in
Chromium, 95 and 102 ms in WebKit. The 1109 ms run showed its first picture
at 40 ms and no frame gap over 27 ms. Its cause is still unknown. That sample
prompted the request timings above. Two instrumented runs in each engine took
96 and 84 ms in Chromium, 105 and 84 ms in WebKit. All eight reads completed
in 74–98 ms. The longest wait for headers was 26 ms on those first visits.

## After the Files move

The 24 visits at 2990b710 used the same fixture as 579086dc. Two samples per
browser describe these runs only. The new list timing probe was present on the
prepared runs. The last guard diagnostic was added before the other visits.

| Phone or desktop | Chromium before | Chromium after | WebKit before | WebKit after |
| --- | ---: | ---: | ---: | ---: |
| First cellular open | 3154, 3102 | 448, 445 | 3471, 3345 | 573, 574 |
| Cellular return | 3042, 3048 | 373, 384 | 3110, 3154 | 409, 403 |
| First prepared picture | 836, 819 | 46, 44 | 1550, 1606 | 58, 49 |
| All eight prepared | 2543, 2501 | 96, 84 | 5551, 5687 | 105, 84 |
| All eight without preparation | 2543, 2501 | 2460, 2567 | 5551, 5687 | 5842, 5793 |
| Phone switches to Ledger | 413, 395 | 224, 225 | 535, 536 | 287, 280 |
| Desktop follows to Ledger | 524, 525 | 334, 339 | 1759, 1681 | 555, 515 |
| Largest pause after stage paint | 113, 121 | 118, 116 | 2378, 1783 | 420, 405 |

Preparing all eight took 7.40–8.38 s in Chromium and 13.26–13.51 s in WebKit.
Without preparation WebKit took 3.5% longer. The first full WebKit image still
needed 4.74–4.94 s to upload. A following WebKit desktop returning to Atlas during
export needed 1130–1240 ms. Keep that return separate from first opening Ledger.

The illustrated archive in `tests/real_setup.e2e.ts` also carries two pictures and
a video. On a Mac runner we saw a 2190 ms switch and three slow reads together.
The later change at 33ff8dd7 shares media slots across pictures, paused video
and exported frames. Locally the stage followed to that archive in 177 ms in
Chromium and 347 ms in WebKit. Those times are on different hardware from CI.

## The wrong page can cost a layout

A later Mac run on b204abfa took 2,268 ms to follow to the archive on the
stage, 1,065 ms on the pen desktop and 1,422 ms on the phone. The job had
no breakdown for the desktops. In both local browsers we found 120 layouts
of long notes from the oldest page on the stage before the first label on
the newest page. Each pen laid out two of the old notes. The SDK chose its
default page before our mount callback could turn to the one to show.

The owner's store now selects its local page before the editor measures it.
The same probe counted zero hidden notes on all three screens in each
browser. It stops at the visible label so idle preview work remains free.
Run `bun run latency setup` to see the per-window intervals and counts.
The ordinary journey keeps its two-second limit. No timing probes run on a
person's board.

## Locating two WebKit pauses

The hosted Mac saw a 916 ms frame gap opening the paired fixture and a 3356 ms
gap with the pen down after visiting Pages on the illustrated archive. Timers
also stopped for 907 and 3356 ms. The local profile showed a 172 ms gap opening
the paired fixture and no gap over 50 ms between Pages and drawing. The slower
CI events have no local attribution.

The first camera fit was measuring a whole page even with a visible first shape.
It now stops as soon as the answer is known. A cancelled SVG export could also
continue after a shape finished. It now checks the signal before reading styles
and at each yield, before asking the browser to load the image and before the
final canvas draw. On the local production build the paired fixture's largest
opening gaps were 87 ms in Chromium and 168 ms in WebKit. Future ordinary
runs print the phase times and both gaps, without storing the pairing URL.

## Long notes on a page with few shapes

A hosted Mac measured a 4221 ms gap after the phone's stroke on the illustrated
archive. In a separate diagnostic both visits, with and without idle page
preparation, finished before the first long page could be rasterized. Those visits
cannot identify what caused that particular gap.

`bun run latency keeper` leaves the desktop open until all ten uploads finish.
Nine pages each hold 120 long paragraphs. Only the front page has short labels,
two pictures and a video. The test measures every frame after the illustrated page
appears. It then compares a stored transparent thumbnail with the same editor's
native rendering. The usual 900 ms pause limit applies even though this visit has
no input. This case runs only on demand. On WebKit, use `--profile` to see which
canvas operation occupied a slow frame. Nested calls overlap.

In the first production build (0eb586d9), idle preparation took 5060 ms in Chromium
and 29780 ms in WebKit. Their longest gaps were 36 and 3682 ms. A separate WebKit
profile found nine long reads. One spent 3513 ms inside `getImageData`. The shape
count alone missed these pages. WebKit now counts long text too. A new edit stops
ongoing renders, conversions and loads even before a store listener gets a frame.

In the first check with layers for long notes, the longest gaps were 33 and 404 ms.
A pixel check on the next visit found zero differences in either 480 × 295 image.
The gaps were 33 and 428 ms. With cancellation during loading, the final check
took 5083 and 29541 ms with gaps of 30 and 355 ms and no differing pixels.
Preparing the WebKit archive still took about 30 s.

## Intermittent waits in a prepared list

Of five fresh Chromium lists at 0eb586d9, four showed all eight pictures in 80–87 ms.
One showed the first at 44 ms but took 1119 ms for the last. All reads started by 51 ms.
One wait for response headers took 1041 ms. The last body arrived by 1105 ms and
the longest frame gap was 27 ms. The header and body maxima can be different reads.
WebKit took 77–95 ms for all eight in five visits. A separate 20-open diagnostic in
one Chromium session did not reproduce the delay. Its cause is still open.

## Counting long text without formatting it

The first long-note check at 61a0626d called the editor's plain text formatter
1426 times while opening eight unprepared pages. Two WebKit profiles spent 189
and 193 ms just in those calls. Counting text runs in the records removed all
1426 calls. Deep or wide labels conservatively use layers at 2048 nodes.
The same profiled list took 6048 and 6003 ms before, 5868 and 5732 ms after.
WebKit spent about two seconds in eight font waits in each run. These figures
include timing hooks. Compare production speed without `--profile`.

## Concurrent WebKit windows

The hosted Mac reproduced a pause on a phone while drawing after closing Pages.
A desktop was reading back a layer of ten long notes. Its read took 1192 ms.
Over that interval the phone missed frames for 1212 ms and the second desktop
for 1129 ms. With preparation disabled the same interaction passed. Asking
WebKit for a canvas with frequent reads did not prevent the stalls.

A long page now splits into at most 64 layers. Two notes share a layer on
the 120-note fixture. Only four layers at a time may be serialized and
decoded, including the one being drawn. As the renderer finishes one it can
start the next font wait. An edit cancels the group. The smaller layers cost
more time in the background on this extreme fixture. In local WebKit the
maximum gap fell from 3682 to 146 ms in groups of four, then 144 ms with
one slot refilled at a time. All ten uploads took 29780, 72161 and 64063 ms
respectively. Both new thumbnails and the full-size dense export matched
the native renderer exactly.

A separate cold first read to generate the pattern tiles took over a second
on a hosted Mac. Precomputing just the first two pixels shifted that time to
a later canvas read. Plain drawings now skip the tiles entirely. The existing
WebKit stage encoder initializes its small graphics context in the worker.
In a diagnostic with worker initialization, both an ordinary stroke and a
stroke timed to overlap the desktop read passed. Run `bun run latency pixels`
to check that the first shape with a patterned fill still gets its tiles
and to see `pattern.png` in each browser.

## The first export can fall on a return visit

On the main Linux runner an eight-label control took 524 ms to follow, up from
125 ms in each of two runs of the identical commit. The dense stage missed
894 ms. On a fresh machine the same code measured 137 ms and a 208 ms gap.
On this Mac, slowing both pages sevenfold reproduced a late gap on both
2696702e (744 ms) and 22bfbe0f (714 ms), after the board was already visible.
A Chromium profile showed style writes continuing straight into serialization.
Style writes now take the same eight-millisecond turns as style reads. Only
values that could contain a CSS URL need the SDK's URL parser. The slow run
measured 454 and 452 ms after the change. These are local samples.

A separate check visited the small board and the dense one twice. On the first
pass the full image was sent before the stage had been quiet for 2.5 seconds.
On returning it needed no new full image, but the missing page picture cost a
second SVG export. Here are the longest pauses after the drawing appeared,
in ms. The control answered page picture requests as an older server would.

| Dense visit | Chromium before | After | WebKit before | After |
| --- | ---: | ---: | ---: | ---: |
| First, full image | 96 | 61 | 155 | 85 |
| Return, page picture | 106 | 61 | 156 | 67 |
| Return control without the page picture | 30 | | 46 | |

The gate checks `after_gap_ms` independently on the first and return visits,
using the existing samples. A warm canvas may still have background work due.
Run `bun test tests/latency_exports.test.ts` to check the pinned exporter's
cancellation and work between turns using a simulated clock.

## Pictures still loading when Pages opens

On a paired WebKit page, two picture reads and a video range waited
together. Delaying the reads reproduced the request failure on this Mac,
with a fourth read from the export. The browser asks its worker for the
pictures even when the worker carries them on the direct line. A canvas
and its exports now share two slots on HTTPS too. The viewer still plays
on a tap without waiting behind these background reads.

The original hosted stroke failure did not repeat with separate per-screen
timings on the hosted Mac, including a press during export. The delayed
media check reproduced the request failure independently. Keep the two
observations separate when diagnosing a future failure.

With three photos at three seconds each, two slots can take six seconds
to finish. The SDK's five-second deadline could let an empty SVG through.
Every export now requires the shapes to have mounted. An unavailable
board picture also fails its export and leaves the next lookup free to
load it again. The list tries again on the next visit. A genuinely blank
page stays blank. Check these transitions with simulated time.

```sh
bun test tests/latency_exports.test.ts src/client/{page_thumbs,video_still,picture_reads}.test.ts
```

## When the Mac has closed the board

Use the same eight Atlas pages for three cases. `switch` asks the phone to
draw from scratch. `pages` waits for the Mac to finish. `reopen` also closes
the stage, advances only the temporary host's clock and requires the idle
sweep to evict the board. The phone must then load eight pictures without
doing any exports. No live daemon setting, route or timer changes for the test.

On an orderly close, up to 2 MiB per board can be reused. A later request
checks the board, live page hash, PNG and size again. A missing or unreadable
file costs a redraw. An edit that removes a picture also retires its saved
copy on close even if nobody opened the list. Keep the disk and owner checks
together when changing this path.

```sh
bun test src/server/{board_registry,page_shot_file,page_shots,http_gate}.test.ts
bun test tests/latency{,_exports}.test.ts
bun test src/client/{board_block,preview_labels,preview_layers}.test.ts
```

A mixed page used to lay out each card between batches of words. Compare
`to_paint_ms` on Ledger with `sync_ms` and `to_message_ms` held steady.
The picture exporter reads the original styles while mounted. Only previews
with matching plain paragraphs share those styles after detaching. Use
`pixels` for native and shared pseudo-style reads, SVG bytes, and exact
pixel comparisons at both the stage and thumbnail sizes. Watch `gap_ms`
as well as `all_ms` on WebKit. Smaller image layers give the user turns
between readbacks but still need time to render every page.

One unprofiled pass per engine on this Mac, comparing the running app
(`e93345ff`) with the combined preview and wake changes. All times are ms.
For the older app the same idle sweep ran with the expected cache miss.
The other rows use two earlier visits on the older build. These are spot
checks on desktop browsers with phone-sized touch contexts.
The cellular simulation starts with the paired line open.

| Visit | Chromium before | After | WebKit before | After |
| --- | ---: | ---: | ---: | ---: |
| First picture after idle close | 517 | 43 | 1399 | 54 |
| All eight after idle close | 2056 | 88 | 5165 | 94 |
| All eight with the stage still open | 86–88 | 81 | 87–91 | 84 |
| First cellular open | 442 | 430 | 554–557 | 525 |
| Stage opens Ledger | 368–379 | 222 | 496–503 | 415 |
| Longest frame after that paint | 78–86 | 67 | 351–376 | 365 |

The WebKit stage pause still warrants investigation. A faster first
frame need not shorten the later pause while preparing its picture.

## Hidden words across frames

The first paint skips labels hidden by view controls. Once the board opens,
a six-millisecond slice measures more shapes for the next view choice. A
loaded Chromium runner rebuilt the same markup 177 times in 342 reads.
An editor used to discard it on every yield. On a slow turn even one
shape can use the whole slice.

Run `bun test tests/latency_labels.test.ts src/client/views_measure.test.ts`
to force that schedule with a simulated clock. With one shape per turn the
same label went from 342 builds to one. All 342 fresh rectangle reads remain.
A pass can reuse up to eight detached labels keyed by HTML and styles.
They leave the DOM between turns. Finishing, stopping or throwing retires them.
After a production build, `bunx playwright test tests/board_open.e2e.ts`
checks first paint, hidden markup and the last label scrolling into view.

## Joining and returning on a paired line

15 December 2026 on this Mac, medians of five alternating runs per build against
`047c1701`, with the same probe. A 390 × 844 phone-sized browser already has a
paired direct line. Tap the 1.3 MB fixture, visit the small board, then tap back.
The stand-in delays both directions by 35 ms and paces downloads at 4 Mbit/s.
These timings cover the tap through the first visible target shape. The test
also waits for the full opening to finish. They exclude pairing and ICE setup.

| Browser | First, ms | Return, ms | Return from socket creation to first reply, ms |
| --- | ---: | ---: | ---: |
| Chromium | 432 → 361 | 340 → 158 | 271 → 95 |
| WebKit | 510 → 439 | 366 → 170 | 276 → 93 |

`BOARD_LINE_SWEEP=1 bun run latency away` crosses 4 and 400 Mbit/s with 0 and
70 ms added RTT. `to_open_ms` isolates the socket opening. `after_open_ms`
ends at the first response. On a first visit that second interval fell from
199 to 129 ms in Chromium and 199 to 126 in WebKit. The updated Mac can take
the tldraw connect with an authorized stream opening. Old peers keep two steps.

The tab remembers at most two complete immutable openings in memory on that
line. A return must be admitted again. The Mac compares the exact response
including permissions, page, schema, clock and every drawing batch. Identical
returns dropped from 200,539 to 262 bytes received on the live channel. The
board channel adds about 2–3 KB. First visits still take about 201 KB live.
A changed drawing or old Mac gets the whole opening. Check both cases with
`BOARD_LATENCY=1 bunx playwright test tests/paired_open.e2e.ts --grep 'a paired return requires'`
after building. The regular paired journey checks the return budget and
compares every page's shape IDs. No measurements run in normal tabs.

## Rust peer

The host runs the pinned upstream [webrtc-rs crate](https://docs.rs/crate/webrtc/0.21.4)
with one child per admitted meeting. Rust cuts and rejoins the two channels' messages.
The page still uses browser WebRTC. Pairing, revocation, request admission, sync and
tldraw stay in TypeScript. The same browser works with a werift host.

Apple Silicon Macs and Linux x64 installs include both programs under `lib/native`.
Other machines and unbuilt checkouts keep werift and the TypeScript picture scaler.
If the peer fails to bind during startup, the board keeps handshake carriage.
Build locally with `bun run build:native`. Keep the tools in the install directory
writable only by the owner. Never point a board at an executable from a request.

Use a Mac with Cargo, rustfmt and Clippy. For the on-demand cross-language suite also
set `TLA_JAR` and `JAVA` as in [formal](../formal/README.md).

```sh
bun run native:check
BOARD_RTC=all bun run latency rtc --repeat-each=6
bun run latency report
BOARD_RTC=rust-host bun run latency away --repeat-each=3
ROUNDS=9 bun native/png/bench.ts ts,rust
ROUNDS=9 bun native/png/bench.ts rust,ts
```

The latency command builds the release-mode peer when needed. The default rtc
run alternates werift with Rust. Use `BOARD_RTC=all` for all six orders with
`--repeat-each=6`. Select `werift`, `rust-parts` (Rust peer and TS framing) or
`rust` (both in Rust) for a single loopback case. Use `rust-host` to bind local
interfaces with the production network policy and no external STUN service.
Save `test-results/latency.json` before the next run. Reports reject mixed
application or executable hashes, interrupted runs and profiling samples.
The reporter counts child CPU and separates codec modes. Probes run only in
the temporary fixtures. Linux runs `sh native/check.sh` in the existing parallel
Rust job. Model replay, mutations, generated cases, real process exchanges and
browser comparisons stay on demand.

Each batch transfers five deterministic 4,196,676-byte PNGs over the real
paired connection on unpaced loopback. It checks each SHA-256, five visible
strokes and one sync stream. A stroke's first draw insertion must be sent during
its transfer. `ack_ms` runs from that insertion to the matching commit.
`ink_ms` runs from pointerdown dispatch to the first animation frame with a
new SVG path for the same shape. Both ends use the page clock, since WebKit
input timestamps can have a different origin. This measures a paint opportunity.
It excludes input queuing and physical display latency. CPU is cumulative host
plus child process time per batch, excluding the browser and runner.

15 December 2026, 20 strokes per browser and transport, four CPU samples.
Nearest ranks match the reporter. Values show werift followed by Rust.

| Browser | Edit p50 / p95, ms | Goodput p50, Mbit/s | Host CPU p50, ms |
| --- | ---: | ---: | ---: |
| Chromium | 108 / 124 → 18 / 31 | 270 → 273 | 1,080 → 820 |
| WebKit | 116 / 140 → 20 / 24 | 256 → 233 | 1,240 → 960 |

Rust reduced acknowledgement delay during a large transfer. WebKit still
took longer to receive the image, 131 → 144 ms. The prototype uses an IPv4
loopback peer per process with no STUN server. These results establish neither
real cellular throughput nor deployment readiness.

### Upstream peer comparison

15 December 2026, later run. Same Mac, browser bundle, fixture and new ink probe.
Each row covers 20 transfers and four CPU batches. The 0.14 reference ran
separately. The other two rows per browser alternated in one run. Report
p50 / p95 in ms for ink, commit and download. Goodput and CPU are medians.

| Browser | Peer | Ink | Commit | Download | Mbit/s | CPU ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | werift | 16 / 25 | 111 / 134 | 129 / 153 | 254 | 1,190 |
| Chromium | Rust 0.14 | 10 / 19 | 19 / 27 | 122 / 134 | 276 | 810 |
| Chromium | Rust 0.21 | 15 / 18 | 4 / 6 | 61 / 80 | 533 | 360 |
| WebKit | werift | 9 / 11 | 128 / 154 | 142 / 171 | 233 | 1,320 |
| WebKit | Rust 0.14 | 10 / 11 | 19 / 22 | 144 / 150 | 233 | 980 |
| WebKit | Rust 0.21 | 10 / 11 | 10 / 11 | 83 / 86 | 404 | 530 |

Look at the slowest transfers too. With 0.21 defaults, two of 20 Chromium
downloads took 1,074 and 2,109 ms. With time-based loss detection and tail
probes (RACK-TLP) plus fair scheduling across channels, the longest of the
40 final Rust transfers took 88 ms. Commit time improved substantially.
There was no consistent local ink improvement.

To isolate a transport regression, run `cargo test --locked link::` in
`native/rtc`. The two peers exchange datagrams in memory on a
virtual clock. One check drops a final packet after a full part, tests both
lanes and checks for duplicates through the subsequent timeout. The other
queues 24 full picture parts before an edit and checks progress and order.
With both settings off the lost packet was still missing at 500 ms and the
edit arrived behind all 24 parts. These checks use the upstream protocol
engine with the fixture's settings. The browser run covers the async adapter.

For comparison, three runs per peer on the simulated 4 Mbit/s, 70 ms RTT line
gave these medians from tap to first target shape. The line was already paired.
The network limit and browser rendering still dominate a first visit. The
large loopback throughput gain did not carry over to board opens.

| Browser | First, werift → Rust 0.21, ms | Return, werift → Rust 0.21, ms |
| --- | ---: | ---: |
| Chromium | 353 → 333 | 152 → 140 |
| WebKit | 450 → 441 | 176 → 171 |

### Installed peer and picture worker, 16 December 2026

On the Mac, six batches in all six orders with `BOARD_RTC=all` and the same bundle.
Each row has 30 transfers and six samples of total host CPU. Edit, ink and transfer
times are p50 / p95 in ms. CPU is the median ms for five edits and downloads.
A capture listener starts the fetch at pointer down to remove the race between two
Playwright commands. Every stroke still has to land inside its own verified transfer.

| Phone browser | Host | Commit | Ink | Transfer | Mbit/s | CPU ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | werift | 103 / 129 | 16 / 23 | 123 / 140 | 273 | 1090 |
| Chromium | Rust, TS framing | 2.8 / 6.5 | 13 / 18 | 57 / 71 | 582 | 350 |
| Chromium | Rust, Rust framing | 2.5 / 6.5 | 11 / 26 | 57 / 69 | 588 | 340 |
| WebKit | werift | 136 / 164 | 8 / 10 | 146 / 175 | 228 | 1360 |
| WebKit | Rust, TS framing | 9 / 11 | 8 / 11 | 80 / 86 | 420 | 550 |
| WebKit | Rust, Rust framing | 10 / 12 | 8 / 10 | 82 / 93 | 409 | 530 |

Most of the gain comes from scheduling the two channels in the peer. Rust framing
takes one host pipe write instead of five for a maximum-sized piece. Host CPU
fell a little further in both browsers. WebKit transfers were 2 ms slower at the
median than with TS framing. Chromium ink p95 varied across runs, so don't assume
faster local drawing. Both codecs use the same browser framing and stream limits.

On a previously paired line, compare `BOARD_RTC=werift` and `BOARD_RTC=rust-host`
with `bun run latency away --repeat-each=3`. Medians from tap to first target
shape in ms on the simulated 4 Mbit/s, 70 ms RTT line were close.

| Browser | First, werift → native | Return, werift → native |
| --- | ---: | ---: |
| Chromium | 346 → 344 | 148 → 150 |
| WebKit | 442 → 433 | 165 → 164 |

This measures local interfaces and a browser traffic shaper. It excludes pairing,
real carrier loss and NAT traversal. The first visit still transfers 200,586 live
bytes and the return transfers 262. Reducing the first payload remains useful.

[Picture copies](../native/png/README.md) include worker dispatch and IPC. Two runs
in opposite order, nine warm misses each, produced the same decoded hashes. At
2732 × 2048 down to width 512, the medians went from 48–55 to 26–32 ms. For filtered
1920 × 1080 alpha down to 1024 they went from 36–40 to 18–19 ms. At 1280 × 720
with random noise down to 512 they went from 23 to 19 ms. Small images stay on
the TS scaler to avoid startup cost.
