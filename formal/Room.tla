-------------------------------- MODULE Room --------------------------------
EXTENDS Naturals, FiniteSets
\* One board room deciding every input (a socket push, a sweep timer, or the
\* result of an outside read) in one synchronous step on its current state.
\* Nothing is checked before an await and acted on after it.
\*
\* Three pictures ({1, 2} kept at board capacity, 3 arriving for a page whose
\* limit is PageMax = 2), one uploaded video whose header is read outside the
\* room, guest shapes capped at GuestMax = 2, and board close. Access
\* revocation during waits stays in InFlight.tla and Grant.tla.

CONSTANTS CheckBeforeWait, SweepBeforeWait, GuestBeforeWait,
          StaleBatchCap, WriteAfterClose, TrustStaleVideo

Pics == {1, 2, 3}
NewPic == 3
PageMax == 2
GuestMax == 2

VARIABLES open, wrote_closed, kept, page, pic_wait, pic_snap,
          video_file, video_asset, vid_wait, guest_shapes, guest_wait

vars == <<open, wrote_closed, kept, page, pic_wait, pic_snap,
          video_file, video_asset, vid_wait, guest_shapes, guest_wait>>

Init ==
  /\ open = TRUE
  /\ wrote_closed = FALSE
  /\ kept = {1, 2}
  /\ page = {}
  /\ pic_wait = "idle"
  /\ pic_snap = {}
  /\ video_file = "kept"
  /\ video_asset = FALSE
  /\ vid_wait = "idle"
  /\ guest_shapes = 0
  /\ guest_wait = "idle"

\* A page pushes an image shape for any picture the board currently keeps.
\* record_authorize checks only that the picture is kept; picture_put owns
\* the page limit.
PagePlace(p) ==
  /\ open
  /\ p \in kept
  /\ p \notin page
  /\ page' = page \cup {p}
  /\ UNCHANGED <<open, wrote_closed, kept, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait, guest_shapes, guest_wait>>

\* Outside the room, an upload's HTTP body arrives before entering the room.
\* No room state is checked before this wait.
PicBodyStart ==
  /\ ~CheckBeforeWait /\ ~SweepBeforeWait
  /\ pic_wait = "idle"
  /\ NewPic \notin kept
  /\ pic_wait' = "reading"
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_snap,
                 video_file, video_asset, vid_wait, guest_shapes, guest_wait>>

\* Synchronous room step for picture_put: check open and the page limit,
\* sweep unshown pictures, keep NewPic and put its asset in one turn.
PicPut ==
  /\ pic_wait = "reading"
  /\ pic_wait' = "idle"
  /\ IF ~open
     THEN /\ wrote_closed' = (wrote_closed \/ WriteAfterClose)
          /\ UNCHANGED kept
     ELSE IF Cardinality(page) < PageMax \/ NewPic \in page
          THEN /\ kept' = (kept \cap page) \cup {NewPic}
               /\ UNCHANGED wrote_closed
          ELSE /\ UNCHANGED <<kept, wrote_closed>>
  /\ UNCHANGED <<open, page, pic_snap, video_file, video_asset,
                 vid_wait, guest_shapes, guest_wait>>

\* Broken variants of picture_put / pictures_sweep (checking the page limit
\* or snapshotting shown pictures before awaiting a sweep, letting a push
\* interleave before the sweep and write commit).
PicCheckAndWait ==
  /\ CheckBeforeWait \/ SweepBeforeWait
  /\ open
  /\ pic_wait = "idle"
  /\ NewPic \notin kept
  /\ Cardinality(page) < PageMax
  /\ pic_wait' = "sweeping"
  /\ pic_snap' = IF SweepBeforeWait THEN page ELSE {}
  /\ UNCHANGED <<open, wrote_closed, kept, page, video_file, video_asset,
                 vid_wait, guest_shapes, guest_wait>>

PicFinish ==
  /\ pic_wait = "sweeping"
  /\ pic_wait' = "idle"
  /\ pic_snap' = {}
  /\ IF ~open
     THEN /\ wrote_closed' = (wrote_closed \/ WriteAfterClose)
          /\ UNCHANGED kept
     ELSE LET live == IF SweepBeforeWait THEN pic_snap ELSE page
              swept == kept \cap live
              admit == CheckBeforeWait \/ Cardinality(page) < PageMax
          IN /\ kept' = IF admit THEN swept \cup {NewPic} ELSE swept
             /\ UNCHANGED wrote_closed
  /\ UNCHANGED <<open, page, video_file, video_asset,
                 vid_wait, guest_shapes, guest_wait>>

\* Outside the room, read the MP4/MOV header of a kept video.
VideoReadStart ==
  /\ open
  /\ vid_wait = "idle"
  /\ video_file = "kept"
  /\ ~video_asset
  /\ vid_wait' = "reading"
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, guest_shapes, guest_wait>>

\* A sweep drops an unreferenced video whose grace period elapsed.
VideoSweep ==
  /\ open
  /\ video_file = "kept"
  /\ ~video_asset
  /\ video_file' = "swept"
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_asset, vid_wait, guest_shapes, guest_wait>>

\* Synchronous room step for video_record_put: recheck open and file
\* retention on current state after the outside header read completes.
VideoRecordPut ==
  /\ vid_wait = "reading"
  /\ vid_wait' = "idle"
  /\ IF ~open
     THEN /\ IF WriteAfterClose /\ (video_file = "kept" \/ TrustStaleVideo)
             THEN /\ wrote_closed' = TRUE
                  /\ video_asset' = TRUE
             ELSE UNCHANGED <<wrote_closed, video_asset>>
     ELSE /\ IF video_file = "kept" \/ TrustStaleVideo
             THEN video_asset' = TRUE
             ELSE UNCHANGED video_asset
          /\ UNCHANGED wrote_closed
  /\ UNCHANGED <<open, kept, page, pic_wait, pic_snap,
                 video_file, guest_shapes, guest_wait>>

\* Synchronous guest pushes: single shape, 2-shape batch, and delete.
GuestPush ==
  /\ open
  /\ guest_shapes < GuestMax
  /\ guest_shapes' = guest_shapes + 1
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait, guest_wait>>

GuestBatch ==
  /\ open
  /\ guest_shapes < GuestMax
  /\ guest_shapes' =
       IF StaleBatchCap THEN guest_shapes + 2
       ELSE IF guest_shapes + 2 <= GuestMax THEN guest_shapes + 2 ELSE GuestMax
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait, guest_wait>>

GuestDelete ==
  /\ open
  /\ guest_shapes > 0
  /\ guest_shapes' = guest_shapes - 1
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait, guest_wait>>

\* Broken variant: checking the guest shape cap before an await and acting after.
GuestCheckWait ==
  /\ GuestBeforeWait
  /\ open
  /\ guest_wait = "idle"
  /\ guest_shapes < GuestMax
  /\ guest_wait' = "checked"
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait, guest_shapes>>

GuestResume ==
  /\ guest_wait = "checked"
  /\ guest_wait' = "idle"
  /\ IF open THEN guest_shapes' = guest_shapes + 1 ELSE UNCHANGED guest_shapes
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait>>

\* The board closes (idle eviction, deletion, or shutdown) at any time,
\* including while outside reads are in flight.
Close ==
  /\ open
  /\ open' = FALSE
  /\ UNCHANGED <<wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait, guest_shapes, guest_wait>>

Idle ==
  /\ ~open
  /\ pic_wait = "idle"
  /\ vid_wait = "idle"
  /\ guest_wait = "idle"
  /\ UNCHANGED vars

Next ==
  \/ (\E p \in Pics : PagePlace(p))
  \/ PicBodyStart \/ PicPut \/ PicCheckAndWait \/ PicFinish
  \/ VideoReadStart \/ VideoSweep \/ VideoRecordPut
  \/ GuestPush \/ GuestBatch \/ GuestDelete \/ GuestCheckWait \/ GuestResume
  \/ Close \/ Idle

Spec == Init /\ [][Next]_vars

PageLimit == Cardinality(page) <= PageMax
ShownKept == page \subseteq kept
GuestCap == guest_shapes <= GuestMax
NoWriteAfterClose == ~wrote_closed
VideoKept == video_asset => video_file = "kept"
=============================================================================
