# From a board interaction to the code that owns it

The [service map](service.md) covers the request, turn and approval IDs.
An accepted guest draft follows D12 → B11 → Q04. A new approval switches
that board’s event journal to SQLite. The event, draft identity, request
identity and approval fingerprint commit together. A lost response can
be replayed while that event is retained. A conflicting edit is refused.
Drafts awaiting a decision still belong to the live room.

A10–A13 cover the path from hydration through echo, steering and Stop.
The first request taken by the engine identifies a turn. A later echo
can join that turn. A queued request has no such membership. The server
checks membership again before accepting a result or stopping the group.
See [turn replay](../turns.ts) and [the journey map](../COVERAGE.md).

## [Gestures](gestures.ts)

| ID | Owner and decision |
| --- | --- |
| G02 | `button_taps` arms only an eligible contact on the same button. |
| G03 | `finger` uses remembered pen input to decide whether a finger pans. |
| G04 | `finger_board` gives one press to pan or selection. Pinch drains through the final lift. |
| G05 | `stroke_phase` distinguishes pending ink, drawing and idle at the chat boundary. |
| G06 | The existing `BlankPress` node handles a pen press on empty canvas. |
| G07 | `eraser_ink_first` keeps a single rub’s target preference until release. |
| G08 | `HoldState` owns the two timers. A completed hold consumes its click. |
| G09 | Existing `tool_after_press` decides the next tool for the current tool and speech state. |
| G11 | `lasso` owns the active trail, the selected shapes and the fading preview. |
| G12 | `block_scroll` releases the block drag to a second contact. |
| G13 | `chat_sheet` tracks which drag can move the sheet and when it settles. |
| G14 | `chat_resize` binds the start width to the contact that took it. |
| G15 | `pull_listen` decides direction before capturing a dismiss gesture. |
| G16 | `rail_drag` transfers a held row to the drop target or cancels filing. |
| G17 | `thinking_dial` guards a scrub by its pointer and ends it on cancellation. |
| G18 | `focus_press` releases the visible focus indicator with its owner. |

The [sketch drag](interface.md) in S13 hands a second contact back to the
canvas. `canvas_video`, `finger_hold` and `living_sketch` exercise recovery.

## [Network](network.ts)

| ID | Owner and decision |
| --- | --- |
| N07 | `direct_road` records which route was available when the request left. |
| N08 | The route and method decide whether a request can be replayed. |
| N09 | `direct_road` lets an idle line rest and probes the current line on return. |
| N10 | `wait_for_open` handles both an already open channel and a later open event. |
| N17 | `line_parts` bounds assembly and releases the lane on completion or failure. |
| N18 | `relay_visitor` matches response parts and completion to a pending request. |
| N19 | `relay_visitor` distinguishes a socket opening from an established stream. |
| N20 | `relay_carrier` tracks one local exchange and abandons it with its peer. |
| N21 | `direct_line` removes aborted waiters before granting the next upload slot. |
| N22 | `direct_line` keeps response ownership from headers through body consumption. |
| N23 | Existing `DirectSocket` exposes browser ready states and closes once. |
| N25 | `gzip_socket` orders decode and delivery and ignores work after close. |
| N26 | `opening_parts` and `staged_socket` check batch order and wait for records to apply. |
| N27 | `reconnect_watch` keeps one deadline across successive wake events. |
| N28 | `HeldReads` scopes reads to a visit. Returning to the same board starts a new visit. |
| N29 | `signal_within` retires the timer with the caller’s abort signal. |
| N30 | `HeldSocket` shares an opening socket and applies cooldown before another attempt. |
| N31 | `HeldSocket` matches an answer to the outstanding ID before delivery. |
| N32 | The socket’s independent wake probe survives cancellation of its final read. |
| N33 | Existing `Polls` keeps capacity through the body and reserves room beside slow media. |
| N38 | `board_store` distinguishes initial sync from repair of an existing editor. |
| N39 | `app` retires the old visit at the address change, before component teardown. |
| N40 | `steady_online` separates a transient disconnect from the status shown on screen. |

`hung_reconnect` and `direct` cover disconnects. `staged_open` and `paired_open`
cover initial loading. The paired drawing screen can fetch the active page first.
Scripts that depend on the whole board still receive it. A tab shares held
reads across visits. Board sync still opens separately.

## [Rendering](rendering.ts)

| ID | Owner and decision |
| --- | --- |
| R01 | `stage_page` gives up the opening preview when the live board paints. |
| R02 | `StagePreviewCache` expires candidates by identity and time. The server validates reuse. |
| R03 | `page_follow_start` changes pages only while following the pen. |
| R04 | `fit_start` distinguishes opening, following and a camera the user moved. |
| R05 | `stage_lent` retires a borrowed tab’s timeout when someone keeps it. |
| R06 | `drawing_uploader` retires an obsolete export on change, including immediate Undo. |
| R07 | `page_quiet` waits for a quiet drawing and a paint before export. |
| R08 | `hidden_frames` transfers a pending callback between a timer and a frame exactly once. |
| R09 | `canvas_blob_worker` tracks encoder availability and retires a failed worker. |
| R10 | `preview_layers` separates image loading, font readiness and completion. |
| R11 | `export_lane` gives one editor one export. Aborted waiters free capacity immediately. |
| R12 | Existing `Board` drawing results and waiting readers resolve on publication or departure. |
| R13 | `BoardRenders` registers a request before dispatch so an immediate reply finds it. |
| R14 | `whiteboard_render` bounds the wait for a stage to accept a render. |
| R15 | `page_thumbs` stops a disposed drawing from publishing a local result. |
| R16 | `page_thumbs` checks the current shared page before installing a preview. |

`pages` and `render` check published pictures. The export path still uses
the editor. A sliced renderer and staged desktop loading both increased
WebKit delays in the comparison runs.
