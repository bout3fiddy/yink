# Board latency

```sh
bun test src/client/talk_watch.test.ts
bun run build
BOARD_LATENCY=1 bunx playwright test tests/board_latency.e2e.ts
```

Add `--project=chromium -g 'two windows' --repeat-each=3` to repeat just one case.
Each test owns a temporary host. Use one worker and the production build. The tests
check the requested content and connection. Timings are observations, except for
generous ceilings on the three stalls fixed below, so that none comes back unseen.
Those run on demand. One check runs with every journey: with two presentation windows
open, a plain status read must answer within 2 s (5.5 s before the fix below).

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
`bun run build`. The always-on check only measures bytes, verifies the newest drawing is
visible, and waits for the remaining pages to reach the store. The longer cases visit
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
