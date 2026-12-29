-------------------------------- MODULE Room --------------------------------
EXTENDS Naturals, FiniteSets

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

PagePlace(p) ==
  /\ open
  /\ p \in kept
  /\ p \notin page
  /\ page' = page \cup {p}
  /\ UNCHANGED <<open, wrote_closed, kept, pic_wait, pic_snap,
                 video_file, video_asset, vid_wait, guest_shapes, guest_wait>>

PicBodyStart ==
  /\ ~CheckBeforeWait /\ ~SweepBeforeWait
  /\ pic_wait = "idle"
  /\ NewPic \notin kept
  /\ pic_wait' = "reading"
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_snap,
                 video_file, video_asset, vid_wait, guest_shapes, guest_wait>>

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

VideoReadStart ==
  /\ open
  /\ vid_wait = "idle"
  /\ video_file = "kept"
  /\ ~video_asset
  /\ vid_wait' = "reading"
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_file, video_asset, guest_shapes, guest_wait>>

VideoSweep ==
  /\ open
  /\ video_file = "kept"
  /\ ~video_asset
  /\ video_file' = "swept"
  /\ UNCHANGED <<open, wrote_closed, kept, page, pic_wait, pic_snap,
                 video_asset, vid_wait, guest_shapes, guest_wait>>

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
