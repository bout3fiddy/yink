# Chat, media and voice

Each row names the code that decides what happens next. Unprefixed files live in
`src/client`. The event tables describe one operation at a time. A phase can be
derived from the existing owner, receipt or resource. A second mutable flag would
let those disagree.

## [Chat](chat.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| C01 | `chat_delivery.first_phase` | Share only a live first read. The last cancellation aborts it. A retired read cannot clear its successor. |
| C02 | `chat_state.Reader` | One fetch or timer owns the next read. Refresh coalesces while aborting. Close retires late results. |
| C03 | `chat_state.LaneSelection` | Wait for a new member relative to the captured crew, then select or expire. |
| C04 | `chat_agents.StartFeedback` | Choosing, sending and waiting for the named agent distinguish refusal from startup. |
| C05 | `composer_slots.slot_phase` | A posting slot stays resident through settlement even after its pending request clears. |
| C06 | `composer_slots.save_for_visit` | `chat_delivery.draft_stored` reclaims room and retries once. A volatile draft stays local. |
| C07 | `composer_slots.move_saved` | Copy into the chat, clean up the board, then publish. Attempt rollback on cleanup failure. |
| C08 | `chat_state.composer_carry` | Local words may follow a pending send. `draft_remote_apply` only replaces an editing slot and ignores initial blanks. |
| C09 | `chat_state.composer_flown` | Require a saved, matching pending ID. `Origin` separates a field snapshot from a retry, even for identical words. |
| C10 | `chat_delivery.Outcome` | Reuse the validated receipt, refusal or uncertainty. `composer_settle` keeps an uncertain ID until retry, poll or discard. |
| C11 | `chat_state.AsideOutcome` | Reuse the separate outcome for sends beside the field. The same posting guard protects the unrelated draft. |
| C12 | `chat_thread.row_key` | Reuse the request identity and `ReceiptState` as a local row becomes confirmed or moves into work. |
| C13 | `chat_state.read_progress` | Derive unread, dirty or synced from local and remote marks. Merge only forward. |
| C14 | `chat_pane.use_follow` | Following, detached and fresh drive Newest. Scroll handlers read the current position before React paints. |
| C15 | `chat_attachment.use_picture` | The active ticket alone can publish, refuse or finish a pick. The panel owns menu, inspection and crop. |
| C16 | `chat_film.Arriving` | Reuse `flight_key_of` on late upload and poster callbacks. Cancelled or moved uploads cannot land in the old chat. |
| C17 | `ask_sheet.SheetTarget` | Match board and ask on reads. A reply retargets the sheet only once its own request appears. |
| C18 | `home_asks.review_phase` | Open questions take precedence. `tick_refused` rolls back only the tap whose write failed. |
| C19 | `agent_marks.visibility` | Hidden marks cannot be reopened. Removal or resolution closes the active annotation. |
| C20 | `chat_work.StopButton` | Stop feedback belongs to the active press. `work_silence` derives idle time from the latest step. |
| C21 | `chat_message.CodeCopy` | Pending copy ends with a timed tick or a selection the browser owns. |

## [Media](media.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| M01 | `picture_attach.picture_resizer` | The encoder falls back from worker to native once. Existing image bounds and placement still apply. |
| M02 | `crop_dialog.Capture` | Disable repeat capture until success or failure. `crop_rectangle` ties the pending frame and rectangle to one drag. |
| M03 | `crop_capture.render` | Selection and crop share one render slot. Release it on every exit. |
| M04 | `server/board_pictures.vacancy` | Reuse a known hash even at capacity. Write only new bytes. `keep` sweeps unreachable pictures. |
| M05 | `server/picture_copies.lookup` | Serve cached bytes, join a worker, start a conversion or refuse at capacity. |
| M06 | `picture_reads.admission` | Queued work waits for a slot. Loading and decoding settle once. Detachment allows a remount before shutdown. |
| M07 | `video_still.Frame` | Cancel a queued request or release an active decoder. Ignore callbacks after settlement. |
| M08 | `media_kept` | A retired generation rejects stale reads and releases displayed URLs. Existing storage limits bound outgoing media. |
| M09 | `server/board_videos.video_admit` | Reserve space for one upload and return it exactly once. |
| M10 | `server/http_video.Probe` | Accumulate a split header, then write or drain. Only a whole validated upload may be kept. |
| M11 | `server/http_canvas_video.video_show_route`, `server/board.video_record_put` | After reading the header, check access, room identity and file retention. Reuse the explicit missing and unplayable outcomes. A success requires a matching canvas record. |
| M12 | `server/board_videos.retention` | Preserve named files and the grace interval before admitting a file for deletion. |
| M13 | `canvas_video.Playback` | The source owns inline playback, recovery and opening. Preserve synchronous opening on a direct tap. |
| M14 | `canvas_video.CanvasVideoViewer` | Opening, mounted, closing and detached distinguish dismissal from late media events. |
| M15 | `chat_media.ViewerProps` | The viewer owns either a picture index or a video. Closing releases that view. |
| M16 | `download.Transfer` | `prepare` counts bytes in memory or scratch storage. Cancellation discards late results. A lost activation waits for another tap. |
| M17 | `file_downloads` | All cards for a source share one transfer. Its completion timer cannot reset a later transfer. |
| M18 | `download_sheet` | Use the same `download_press` and `download_cancel` after selection checks. Closing releases the sheet’s transfer. |
| M19 | `server/http_whiteboard.crop_submit_route` | Only one enlarged body can be read, checked, processed or retired. Always release admission. |
| M20 | `cli/whiteboard_video.video_write` | Verify the declared length and hash before returning success. Discard a partial or changed file. |

## [Voice](voice.ts)

| ID | Owner | Decision |
| --- | --- | --- |
| V01 | `voice_record.access` | Distinguish an existing grant from a request. `microphone` stops streams that arrive after timeout. |
| V02 | `voice_record.Prime` | One opening or warm stream owns the expiry timer. `prime_take` transfers ownership exactly once. |
| V03 | `voice_record.Meter` | A closed meter ignores late samples. `voice_heard` keeps the existing silence diagnosis. |
| V04 | `chat_voice.Capture` | Only the current start can enter recording. Pausing retains the recorder and cancellation retires a late grant. |
| V05 | `voice_record.recorder_end` | Finish shares one result. A cancelled recording cannot turn into a draft. |
| V06 | `voice_record.voice_early` | Name an early draft while posting or stored. Stop offering it after a failed piece. |
| V07 | `talk_take.Capture` | Starting owns the pending marks. Running and paused own a run. Stopping releases the capture independently of upload. |
| V08 | `talk_take.tick` | Separate the lasso path, new drawing, carried target and blank page when splitting phrases. |
| V09 | `talk_take.SegmentStage` | Closing recorders drain their audio in phrase order even if the second stop callback arrives first. |
| V10 | `talk_take.Run.upload` | Serialize pieces. Wait for closing recorders before sending the tail and final stop. Failure retires queued work. |
| V11 | `server/board_takes.piece_placed` | Reuse `PieceOutcome` and phrase states. Accept the last replay and reject a gap or a stopped take. |
| V12 | `server/board_takes.Delivery` | Interim words stay provisional. Final acceptance requires a whole offer and matching piece count. |
| V13 | `talk_card.Submission` | Check all held takes before sending. Release only the named takes on acceptance. |
| V14 | `server/board_takes.transcript_phase` | `Board.takes_words_keep` can copy words only after Stop and settlement of every phrase. |
| V15 | `server/board_takes.now` | Show the newest live take. Quiet and stopped recordings are ineligible. |
| V16 | `cli/listen_ear.Transcriber` | A child is idle, busy or killed. Cleanup ignores callbacks from the previous process. |
| V17 | `tools/hear.py` | `Audience` times quiet from the last departure. `Listener` retires a failed socket and retries once. |
| V18 | `tools/hear.py` | `voice_progress` keeps partial words or a completion time. Ignore late partials of completed drafts until expiry. |
| V19 | `talk_board.now_row` | Stable words require both the same take ID and the same phrase number. |
| V20 | `voice_report.reporting` | Enforce the probe count and encoded size before sending an incident. |
| V21 | `tools/voice_cleanup.py` | `download_verified` checks the archive hash. `stage_cleanup` requires every expected file before promotion. |
| V22 | `tools/voice_cleanup.py` | `BoardVocabCache` reuses live entries and rebuilds on expiry. The cache clears at capacity. |

## Evidence and limits

- `composer_slots.test.ts` covers settlement reentry, unreadable storage and migration rollback.
  A crash between the two storage writes or a failed rollback can leave two copies.
- `home_asks.test.ts` covers an older refusal arriving after a newer tap. Confirmation here
  means the displayed board state agrees with the tap. The page retains the local tick for undo.
- `video_message.test.ts` covers split upload headers. `download.test.ts` exercises cancellation,
  duplicate presses and delayed activation. The `whiteboard-video` CLI test also corrupts a saved copy.
- `voice_record.test.ts` controls microphone grants and checks audio bytes under both callback orders.
  `talk_watch.test.ts` switches take IDs during interim words. `tools/voice_cleanup_test.py`
  covers reconnect, expiry, failed installation and the cached cleanup model.
- The event tables abstract repeated polling and browser timers. A denied read may still
  poll while an agent starts. These checks do not prove browser gesture timing, microphone
  hardware behavior, or equivalence between the implementation and the formal models.
