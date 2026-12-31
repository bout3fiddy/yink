# Service state owners

Use the IDs to find events in the linked tables. A phase can be derived from an existing
receipt, handle or file. The owner checks that evidence each time it acts. “Retained” below
marks boundaries that already had an explicit owner.

## [Boards](boards.ts)

| ID | Owner and transition |
| --- | --- |
| B01 | `running_wait` distinguishes waiting for a live owner from starting a child. |
| B02 | Retained `server_state_claim` returns held or claimed. Release verifies the PID. |
| B03 | `shutdown_install` stops admission, drains work and closes once. |
| B04 | `BoardRegistry.prepare_rooms` separates first setup, activation and reopen. |
| B05 | `id_unused` checks disk and registry before allocation, or returns exhausted. |
| B06 | `placement` selects filing, reordering or no change before the registry write. |
| B07 | `cleanup` keeps the deleted ID pending until pruning and room removal succeed. |
| B08 | `residency` protects home and in-use rooms. A candidate leaves after close. |
| B09 | `Board.connection` checks socket identity on replacement and detach. |
| B10 | `Persistence` binds a deadline to dirty data and keeps a failed save unsaved. |
| B11 | `BoardEvents.commit` reads back uncertain writes before publishing a new state. |
| B12 | `NativeScene` checks authorization and decides the write in the same turn. |
| B13 | `revision_write` commits records and receipt together. Only 1.13.0 import uses `revision_settle`. |
| B14 | `replay_window` distinguishes fresh, retained, expired and unknown edits. |
| B15 | Retained `change_members` checks roster revision and records reconciliation debt. |
| B16 | `BoardRegistry.attach` selects preservation or interruption at the handoff. |
| B17 | `private_text` verifies the installed file before recovering a partial link. |
| B18 | `agent_logs_prune` separates protected output from eligible old logs. |

## [Requests](requests.ts)

| ID | Owner and transition |
| --- | --- |
| Q01 | `delivery` derives exposure from the receipt. Only the first dropped frame rolls back. |
| Q03 | Retained `Ending` decides the terminal reason independently of acknowledgement. |
| Q04 | Retained `BoardEvents.replay` checks identity, expiry and conflicting content. |
| Q05 | `Progress` allows draft and spoken progress together until a terminal update. |
| Q06 | `choose` separates a pending choice from replay and conflict. |
| Q07 | `review` applies the same check, uncheck or no-op to active and archived requests. |
| Q08 | `ask` checks replay before wait depth and cycles in `ask_waits_on_asker`. |
| Q09 | The registry listener owns awake or sleeping presence for the current lease. |
| Q10 | `RequestListener` binds unsubscribe to a waiting or delivered subscription. |
| Q11 | `Dispatch` gives one reservation its scheduled timer, active send or blocked fault. |
| Q12 | `recover_attempt` separates an unsent attempt from settled or uncertain delivery. |
| Q13 | `Publication` drains pending writes before the final piped answer. |
| Q14 | `receiver_send` separates connecting, pre-send work, sent data and completion. |
| Q15 | CLI `ask` polls, waits on the cursor and ends on the answer. |

## [Agents](agents.ts)

| ID | Owner and transition |
| --- | --- |
| A01 | `agents_offer` arbitrates launch reservations, join and expiry. |
| A02 | `ModelBook` owns one query and timestamps cached and failed answers. |
| A03 | `Admission` permits a binding only after naming and joining or adoption. |
| A04 | Host `exit` distinguishes retaining membership from leaving. |
| A05 | `listen_retry` bounds absence separately from the stream result. |
| A06 | `Listening` admits a restart only from its own delayed callback. |
| A07 | `stream_session` grants one output credit, then drains before close. |
| A08 | `watch_owner` binds cancellation to the parent or pipe lifetime. |
| A09 | `spool_take` lets only the current claim hand off or release a link once. |
| A10 | Host hydration owns cancellation until it can hand a request to the turn. |
| A11 | `HostCore` associates steering and results with the turn that took the request. |
| A12 | `HostCore` distinguishes Stop before dispatch, before echo and on a running turn. |
| A13 | Host acknowledgement writes serialize per request through settlement. |
| A14 | Host `Question` tracks posting and waiting by key, ignoring late replies. |
| A15 | `CodexBridge` holds startup input, then owns a thread and any interruptible turn. |
| A16 | `AgyBridge` separates interruption from settlement and resume. |
| A17 | `Thinker` can defer rest until it has a resume ID and no turn in progress. |
| A18 | Host `idle_phase` coalesces rechecks around the existing `idle_decide` guards. |
| A19 | `AgentsAsleep` keeps wake scheduling with the sleep record it belongs to. |
| A20 | Retained `lane_pick` selects kept or spare. `drawer_shed` retires expired lanes. |
| A21 | `DrawerCore` owns working and waiting jobs. `Drawing` retains attached replies only. |
| A22 | `Told` tracks the first briefing independently of delivered pages. |
| A23 | `BriefWrite` coalesces changes while a refresh is writing. |
| A24 | Host `note` holds a writing, tidying or cancelled worker until exit. |
| A25 | `ChatRead` keeps a cursor only while waiting, restarting lookup after failure. |

## [Devices](devices.ts)

| ID | Owner and transition |
| --- | --- |
| D01 | `name_state` classifies current, migrated and invalid computer and door names. |
| D02 | `device_paired` keeps successful links for saved icons and strips refused codes. |
| D03 | `Devices.redeem` spends a use before enrolment, including a failed write. |
| D04 | `withdraw` saves revocation and clears open codes before notifying peer owners. |
| D05 | `probe_shared` shares discovery. `serve_origin` checks the caller’s own port. |
| D06 | `Invitation` permits the latest issue to replace a code. `TimeLeft` shows expiry. |
| D07 | `Guests` binds a one-time token to an admitted knock until pickup or expiry. A refused name keeps the token. |
| D08 | `revoke` removes the active lease before notifying sockets. |
| D09 | `use_multiplayer_me` resolves identity. `use_knock_state` owns one pickup poll. |
| D10 | A `Visit` owns snapshot cancellation, the visible poll and pause on hide. |
| D11 | `record_authorize` uses the prior guest stamp to admit shape updates and deletes. |
| D12 | `draft_decide` prepares approval. `draft_committed` follows a journal receipt. |
| D13 | `PeopleSend` preserves text on refusal and clears it on success. |

## Limits

The turn changes (A10–A13) and approval journal (D12) are separate from the service
refactor. The tables omit payloads and time. The replay, spool and discovery tests exercise
combined progress, repeated release and concurrent lookups on different ports. Checking
the tables alone cannot verify disk failures, real process timing or browser navigation.
