# Interface transitions

These 64 audit entries cover five subsystems. Names refer to production code under
`src/client` unless a different directory is shown. “Existing” identifies an owner
that already enforced the decision. “Gestures” marks the separate contact work.
The adjacent tables describe behavior at event boundaries. They do not execute in the app.

## [Home](home.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| F01 | `board_sessions`, `list_poll.arrival` | A merge supersedes any read started on the prior list. |
| F02 | `home_latest`, `list_poll` | Read while empty or visible. Skip unchanged snapshots and stop on departure. |
| F03 | `FollowHub.watch` | The current subscription owns its timer, read and restart. |
| F04 | `FollowHub` in `follow_client` | One writer drains coalesced drafts. A reply belongs to the watch that posted. |
| F05 | `delivery`, `follow_bindings` | Defer remote turns during a local choice. Deliver only the newest after acknowledgement or failure. |
| F06 | `delivery`, `shared/follow_state` | Ignore stale drafts and echoes. Existing read merge and board pruning own stored cursors. |
| F08 | `shared/todos.suggestion_topic` | Distinguish eligible, muted and existing suggestions. |
| F09 | `shared/todos.make_room` | Keep space, reclaim completed history or refuse the addition. |
| F10 | `todos_data.Feed` | Publish loading, current, closed or offline snapshots from the active loop. |
| F11 | `todo_sheet.use_save` | A save owns success or refusal until the selected task changes. |
| F12 | `features_data.Features` | Superseding a read aborts its owner. Retain the last known set. |
| F13 | `home_work.Press` | Keep the card through reordering. Matching cancellation or click releases it. |
| F15 | `cli/packs.pack_place` | Replacement owns a backup for rollback. Existing `server/http_packs.in_turn` serializes changes. |
| F16 | `cli/packs.packs_shown` | Distinguish absent, installed and assigned packs before reporting use. |
| F17 | `KeptWords.save`, `settings_parts` | Queue another save behind the current write and use its confirmed base. |
| F18 | `settings_page.use_preference` | Only the matching save can mark a current selection saved or refused. |
| F19 | `settings_devices.use_devices` | One read owns naming and rereading. Forget confirms the chosen device, then refreshes. |

## [Navigation](navigation.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| P01 | `app.use_address`, `OwnerApp` | A person pushes history. Follow replaces it. Only a previously known missing board redirects. |
| P02 | Existing `page_generation`, `server/http.stale_generation` | A tab captures its epoch once. The server compares writes and sync against its current epoch. |
| P03 | `session_rail`, `rail_stand` | Derive the rail layout from the screen and saved choice. Reopening cancels focus restoration. |
| P04 | `use_making`, `rail_projects`, `use_name_finish` | Separate naming, posting and confirmed removal. Submission and cancellation each settle an edit once. |
| P05 | `board_pages_view.page_beside_install` | Only deletion of the observed page can consume its saved neighbor. Check survival before switching. |
| P06 | `BoardPages`, `use_name_finish` | Wait for complete records before listing. On teardown save an undecided page name. |
| P07 | `place_arrive`, `arrival_watch` | A scheduled reveal can consume only its own destination. |
| P08 | `view_keep`, `arrival_watch` | Cancel a pending first fit on departure. Flush a dirty camera once. |
| P09 | `view_glide.camera_glide` | Ignore internal stops while applying. Retired ticks cannot act on a successor. |
| P10 | `top_strip_view.use_strip` | Folded, covered and open strips respond differently to outside presses. |
| P11 | `plain_text.use_plain_text` | Composition owns interim text. Synchronize only after offering an edit. |
| P12 | `motion.use_presence` | Exiting panels stay inert. Finish or cancel the exit once. |
| P13 | `removal_repaint`, existing `surface.wait_for_view` | Cancel pending promotion or release the layer. The editor's pending map owns first visibility. |
| P15 | Existing `native_timeline`, `native_history_flow.flow_next` | Order person and agent steps, barriers and limits before advancing. |
| P16 | `NativeHistory.intercept`, `ink_continues` | Ignore own applications. Only a matching open stroke can rebase. |
| P17 | `tap_action`, `NativeHistory` | Step, queue or reject each tap. Disposal retires shortcuts, effects and callbacks. |
| P18 | `screen_keyboard.keyboard_monitor` | Measure lost height at the current scaled width. Rotation resets the baseline. |
| P19 | `board_loading.after_arrival`, `arrival_watch` | Move immediately if whole. Otherwise hurry records and recheck readiness and ownership before moving. |
| P20 | `board_menu.menu_offer` | Each mount withdraws its own rows even when two offer the same action. |
| P21 | `notice.use_notice`, `rail_mark.use_plant` | Dismiss only the current notice. Retain a departing plant for one exit. |
| P22 | `UndoLog` | Retire observations when logging or the editor changes. Always restore a hidden layer. |

## [Scripts](scripts.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| S01 | `native_view_choice` | Restore the chosen mode after rendering at rest. |
| S02 | `native_view_choice`, `view_switch` | Only the contact that armed a tap can finish it. Existing keyboard guards bound choices. |
| S03 | `board_scripts.activation` | A failed source waits for an explicit restart. Changed code needs its own permission. |
| S04 | `script_sandbox.Inbox` | Bound and coalesce pre-ready events, drain on ready and reject after close. |
| S05 | `board_scripts.edit` | Verify current source and page before admitting an edit during delayed reconciliation. |
| S06 | `board_scripts.cancel_preview` | The scheduled pose frame owns the pending preview until paint or cancellation. |
| S07 | Existing `board_scripts.standing_next` | Labels enter, stand, leave or re-enter using the previous label identity. |
| S08 | `script_drags.Grip` | A contact may lift while its script wakes. Resolve once to a target or cancel. |
| S09 | `script_tones.Output` | Reuse an audio wake in progress. Existing voice ownership limits and releases tones. |
| S10 | `sketch_run.Run` | Each caption owns its worker, review, pending write and cleanup. Overlapping roles switch only after review. |
| S11 | `revision_change` | Unchanged inputs stay put. Refresh a reader and stop a stale writer. |
| S12 | `SketchRun.apply` | Recheck input before sending. Retirement clears the preview and suppresses late replies. |
| S13 | Gestures, `sketch_layer` | Handle capture, competing contacts and pinch forwarding belong to gesture arbitration. |
| S14 | `cli/script_try.Execution` | Distinguish callback execution, normal completion, explicit end and failure. |

## [Installation](install.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| U01 | `site/install` | Separate required job failure from an optional speech warning. |
| U02 | `site/install`, `Dockerfile` | Select native or container install. Probe Node SQLite before committing to that runtime. |
| U03 | `cli/install`, `cli/install_https` | Separate existing configuration from first run. HTTPS setup retains its own outcomes. |
| U04 | `server/http_update.Lookup` | Readers join one lookup while cached metadata stays available. |
| U05 | `update_data`, `server/http_update.update_answer` | One UI check at a time until reload. Existing update records reconcile success, failure and age. |

## [Site](site.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| W01 | `demo_page.Demo`, `demo_fit_follow` | A ready demo owns its store. Manual movement releases automatic fitting. |
| W02 | `site/site.js` | Sound waits for an active context. Character animation restarts on a new press. |
| W03 | `site/site.js` | Viewport playback yields to a chosen film. |
| W04 | `site/site.js`, `site/docs/docs.js` | Only the current copy request may change feedback for a control. |
| W05 | `site/docs/docs.js` | Selection, dismissal or resizing closes the drawer. Page hide retains its offset. |
| W06 | `site/docs/docs.js` | A manual pause survives scrolling. The drawing observer releases each revealed drawing. |
| W07 | `site/docs/docs.js` | Preload and search share one index read. Paint the result only while open. |

## Checks and boundaries

Focused regressions cover retired Follow writers, queued prompt saves, page deletion
ordering, first fit after departure, late animation ticks, retired Undo callbacks,
sandbox readiness and script source changes. The documentation journey in
`tests/site.e2e.ts` observes playback requests across a real scroll. It does not test decoding.
Installer fixtures cover SQLite detection, explicit runtime choice and the Dockerfile
probe. They do not build a container.

The tables abstract recovery. For example, a failed project creation can end the
field and report an error before a person retries. Page readiness here still comes
from the store. A script write already sent may finish after local retirement.
Client cleanup prevents a stale reply from changing the next run.
