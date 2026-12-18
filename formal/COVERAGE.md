# Journey map

Each row names a part of Yink, its models and related files in `tests/` (omit
`.e2e.ts`). A model covers the promises in the last column. A journey tests
a particular execution of the app. A file in a row can check much more than
the model, including layout, timing or platform behavior. A dash means no
corresponding check at that level. Some paths have several entries.

| Area | Models | Browser files | What the models check and where they stop |
| --- | --- | --- | --- |
| Work across devices | Workspace | whiteboard home_work agent_marks stage_camera stage_open render | Home to a paired board, draw, submit, review, edit, answer, mark checked and undo. A delayed preview cannot regress the stage. Two boards, two pages, one job. No rendering or camera math. |
| Home and projects | Library WorkspaceStore | projects_nested sessions home_work | Two nested projects and one board. Reject cycles and stale moves. Keep contents when unfiling. Recover a pending deletion across independent file replacements. |
| Tasks | Tasks WorkspaceStore | todos | Same topic on two loose boards. Skip, expire, mute, accept, complete and reopen. Preserve accepted work and reject late changes on deletion. |
| Following a device | Follow Pages | follow place_go board_pose view_kept pages | Three draft keys, two live entries and five updates. Check sequence, read position and page scope. Two devices can reopen or delete among four pages. No pixel positions. |
| Device and guest access | Pairing Admission | pairing_long_name pairing_networks link_chat multiplayer guest_sketch | Spend a code, approve a knock, lose the reply, expire a lease, revoke and restart. One redemption at a time. No cryptography or network identity proof. |
| Access ending midway | InFlight | — | One request that waits any number of times and one socket, with access ending in any wait. Nothing is done or told after it, and no socket closes before it. [in_flight.test.ts](../src/server/in_flight.test.ts) ends access after each check that a request makes. |
| Board connections | Slots | multiplayer | The owner's pages and the guests' in four places. Guests leave the owner one. No reconnects or roles. |
| First layout | FirstPage | real_setup pages staged_open | Stage, pen and guest, two pages, a stale bookmark and one reconnect. No browser layout cost. |
| Visit ownership | Visit | projects_nested home_settings | One effect, retiring before render or while opening. No browser timing. |
| Follow navigation | PlaceTurn | home_settings | One local choice and two foreign turns. Delayed reads, echoes, refusal and close. No wall clock. |
| Opening the app | KeptPage | home_open | Three builds, a network that comes and goes, one unpairing. The kept page always has its files, a refusal empties the device, a touched page is never taken away. Not the picture or its time. |
| Settings dot | UpdateDot | projects_nested | One check for Home and the rail through three visits, a retained list and late replies. No transport timing. |
| Reading chat | Reading | chat_newest chat_edge_hold phone_agents | Equal-height footer swaps and resize while following or reading older messages. No browser geometry. |
| Rust picture copies | Png | — | Every pair of axis lengths up to 16. Each source pixel is fully counted and only complete output pixels are committed. No PNG decoding, rounding, process or cache model. |
| Host Rust peer | Rtc | paired_open | One answer, board and live lanes, invalid order and terminal shutdown. No ICE, timing or congestion model. |
| Direct child lifetime | PeerSlots | paired_open | Two slots, probe exit, revocation and delayed cleanup. The implementation also caps all devices together. |
| Browser parts | Frames | paired_open | Two admitted lanes, one partial frame each, 32 early parts, ping, exact limit and overflow. No reordering or relay parser. |
| Getting connected | Roads Opening Join | direct brief_drop hung_reconnect staged_open board_open one_canvas | Choose a route for one read or write. Retry a read once. Three ordered parts of a snapshot, a flush, loss and store confirmation. One authorized sync opening, reuse on exact match, late replies after cancellation. No WebRTC implementation or congestion model. |
| Page previews | Previews | board_latency pages | One page, two hashes, private views, revocation during upload, optional persistence and a lost write. PNG validation and byte limits are implementation tests. |
| Shared connection | Held | hung_reconnect board_latency chat_latency | Three held reads. Reuse an id after cancellation, finish in any order and drain on close. No timing or socket implementation. |
| Live lists | News | sessions home_work projects_nested workflows | One page and three changes, any of which may ring no bell. A move kept or refused, a late callback and leaving. One recheck bounds the wait. No clock, burst or wire format. |
| Shared drawing | Canvas Revisions History | native_board native_scene native_tab_ink native_view_edit native_views scenes generation | One target, a disjoint edit, deletion and stale generation. Separately check four append ids with bounded replay and a shared Undo with up to eight queued taps. No arbitrary record graphs. |
| Touch and Pencil | Contacts | finger_draws finger_hold ink ink_contact eraser_ink_first pencil_selection tools | Contact ownership, pinch, cancellation, focus and remembered Pencil. Stroke parity detects extra marks. No coordinates, palm classifier or event delivery guarantee. |
| Live components | LiveViews | live_components | Two shapes with two runs each, two source revisions, one field bit per view. Edits and exits stop builds and clear local state. Delayed callbacks cannot take over a new run. One input owner. View changes retain fields. No compiler, browser isolation or layout model. |
| Interactive content | Scripts Sketches | board_script living_sketch interactive_authoring | Two source hashes, two shapes and one queued batch. Stop, replace, lock and stage role. Sketches checks three captions sharing two marks, independent previews, stop, exit and approval. Script behavior and sandbox internals are outside this model. |
| Media lifetime | Media | canvas_video chat_video remove_attachment | One video shared by two requests and a canvas reference. Partial uploads, replay and sweeping. Image transforms, codecs and downloads need real tests. |
| Typing and sending | Chat Composers Transfers | chat chat_video chat_ink chat_newest chat_return chat_track waiting_message tray_steering | Lost receipt, retry, polling, review, unread state and stable row identity during playback. Two chat fields, remote replacement, later words and refusal across reload. Migration preserves both parts on a failed copy. No layout or scrolling. |
| Voice | Speech Workspace | voice voice_kept voice_recovery talk | Pieces, partial transcript, final words, stop, listener lease loss and restart. No microphone, codec or word accuracy. |
| Kept voice notes | VoiceKeep | — | One writer, two boards, three recordings over four days. A failed read leaves the original notes for the next recording. Import whole notes, seal before commit, charge once, check replay by key and sweep unreferenced blobs. Today's bare files count until replaced. Keep three days within ten units, reserving six for today. Assumes atomic rename and SQLite commit. [voice_store.test.ts](../src/server/voice_store.test.ts) checks real files and limits. |
| Guest submissions | Drafts Workspace | guest_sketch multiplayer | Six submissions in a live room, two pending and four history slots. Check refusal, rollback, dismissal and size. Room eviction ends this in-memory history. |
| Answering and handoff | Requests Claims | attach ask_reply agent_drawer multi_member stage_takeover | One journal entry across repeated recovery. Separately check two identities, two requests, one takeover or member removal, uncertain delivery and stale inspection. |
| Working folders | Folders | — | Two boards, one old link, three possible folders. Restart keeps local hints and starts in the board. No filesystem faults or model judgment. |
| Sending by itself | AutoSend | auto_send | Four words, one message in flight, one refusal. No judging of when a voice rests. |
| Chat recording | Ear | auto_send voice voice_kept voice_recovery talk | Two open chats, even on one board. Each keeps its own speech, wake callback and level buffer through overlay, device swap and restart. Pause or close retires the recorder, ear, timers and swap together. One delayed callback may outlive any number of turns. Two alternating recording identities. [Scope tests](../src/client/chat_scope.test.ts) drive fake devices and time. No codec or device scheduling model. |
| Agent communication | Agents Wake | agent_ask agent_host agent_idle agent_presence | Five agents with one outgoing wait each. Check queue cycles. A separate local receiver can lose a reply or race Stop and restart. No process scheduling or idle policy. |
| Waking a sleeping host | Resume | agent_idle | One host with an interrupted listener. It must have a quiet interval on the current stream before going back to sleep. Excludes process scheduling and delivery after disconnection. |
| Workflows | Workflows Schedule | workflows | Two workflows, two runs, two keys, two plays by the person or an agent, the flag switched twice, two agents started for each run. One run per key across replay, one agent started for a run takes it and no board agent ever does, replay by request id, one end per request in the stream, nothing starts while off. Schedule: a period of two over six ticks, three runs, a window from two to four, a host down across due times. Stream eviction and arrivals are unit tests. |
| Release and installation | Release | — | Three commits and a candidate. Only tag its tested commit and report a completed download with successful exit. CI scheduling and the actual installer run separately. |
| Gate selection | Gate | — | Two journey files, units, speed and integration. A UI change keeps all browser and speed jobs. Only a branch on a verified base can narrow the run. An early failure remains red and consumes no pending work. A branch result cannot qualify a release. Path classification, process lifetime and GitHub steps are checked separately. |
| Appearance and interactions | — | agent_sheet block_scroll board_block canvas_editor canvas_picture card_geo chat_typography components crop demo_board field_hint focus_ring home_icon home_settings motion phone phone_agents picture picture_copies script_look toolbar_paste top_bar webkit_board | These browser checks cover additional UI behavior, settings, images and platform details. |
| Responsiveness | — | board_latency chat_latency drawer_timing ink_cadence ink_pace | Frame, polling, navigation and latency measurements require a running app. |
| Journal migration | JournalSwitch | — | One file, two updates. Staging, publication, crash before confirmation and restart. Assumes atomic rename and SQLite transactions, with durable commits. |
| Answer review | TurnReview | home_work | Three requests, one carried forward. ACKs in either order, two list orders, archiving and checking the answer. Does not cover expiry. |
| Approval retry | Approvals | guest_sketch multiplayer | One frozen draft and two possible edits. Refusal, revocation during approval, loss after commit, restart, exact replay and retirement. Pending drafts live only in the room. |
| Steering and Stop | Turns | agent_host tray_steering home_work | Two messages with arbitrary echo order and a separate agent turn. Stop before or after echo, one final answer. No provider timing assumptions. |
| Pan and zoom | Gestures | finger_hold living_sketch canvas_video | Two fingers, hold timeout, pan, select, control, video, lost release and blur. No browser event ordering or camera math. |
| Swipe to check | Gestures | components | One or two horizontal moves and a lift at sampled times on either side of 80 ms. The last displacement and elapsed time through lift decide a flick or pullback. [Handler tests](../src/client/swipe_release.test.ts) exercise the speed and distance boundaries, cancellation and another pull. Assumes ordered timestamps. No spring or layout model. |
| Tab reads | TabSession | hung_reconnect direct faults real_setup | Two generations and two replies. Read cancellation during wake, spare poll capacity, revocation and stale replies. No throughput model. |
| Export jobs | RenderJobs | pages render | One lane, two pages and two content revisions. Completion after edit, switch, close or private view. No pixel or time bound. |
| Prefetch | PageArrival | staged_open board_open board_script paired_open | Two pages. Select while loading, interrupted transfer, store confirmation, reconnect, revocation and scripts spanning pages. No real record graph. |
| Downloadable files | — | board_files | The browser journey checks visibility, feature switching and downloads. |
| Public site | — | showcase site | Public pages and presentation use browser coverage. |

The manual checker compares this index with the filenames. It detects omissions
and stale references. It cannot infer whether a journey actually asserts the
right thing. Review the last column when expanding a feature or changing its
failure modes.
