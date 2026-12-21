---------------------------- MODULE TouchWake ----------------------------
EXTENDS Naturals
\* Touch click recovery and bounded late compatibility-click suppression
\* across sequential and rapid taps on two controls (src/client/touch_wake.ts).
\* Each unhidden lone touch tap produces exactly one click: late compatibility
\* clicks are suppressed within a bounded window without swallowing keyboard
\* clicks, other controls, or post-expiry clicks, and a quick second tap does
\* not cancel a prior tap's pending recovery.
CONSTANTS NoLateSuppress, SuppressKeyboard, SuppressOther, KeepSuppressForever,
          CancelOnBegan, CancelAllOnClick, CancelOnSynthetic, ClearOnBlank,
          ClearOnDrag, ClearOnFollowUpTap, CancelPendingOnKey, DoubleSchedule,
          DropSecondFallback, DropRapidSameSource, DropRapidCrossSource, IgnoreHomeReplay,
          CancelPendingOnHomeMouse, CancelPendingOnMouse, SwallowMouse, EvictSuppressed,
          RecoverBesidePointer, KeepTouchOnHide, KeepTouchOnBlur, RecoverPointerDrag,
          ExpireSeenBeforeLift, ExpireSeenAfterGhost, OverwriteHeldHomeMouse
VARIABLES taps, clicks, pending, follow_pending, suppressed, late_due, expired, hidden,
          last_source, swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh
vars == <<taps, clicks, pending, follow_pending, suppressed, late_due, expired, hidden,
          last_source, swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

Controls == {1, 2}
Cap == 2

PendingTotal == pending[1] + pending[2]

Init ==
    /\ taps = [c \in Controls |-> 0]
    /\ clicks = [c \in Controls |-> 0]
    /\ pending = [c \in Controls |-> 0]
    /\ follow_pending = [c \in Controls |-> 0]
    /\ suppressed = [c \in Controls |-> 0]
    /\ late_due = [c \in Controls |-> 0]
    /\ expired = [c \in Controls |-> FALSE]
    /\ hidden = FALSE
    /\ last_source = [c \in Controls |-> "none"]
    /\ swallowed_key = FALSE
    /\ swallowed_mouse = FALSE
    /\ swallowed_other = FALSE
    /\ swallowed_fresh = FALSE

\* A lone primary touch tap begins and ends on control c (up to Cap live pending taps),
\* observed via either the pointer or touch fallback path.
TapEnd(c) ==
    \E src \in {"pointer", "touch"} :
      /\ ~hidden
      /\ taps[c] < 2
      /\ PendingTotal < Cap
      /\ taps' = [taps EXCEPT ![c] = @ + 1]
      /\ last_source' = [last_source EXCEPT ![c] = src]
      /\ pending' =
          IF CancelOnBegan THEN [k \in Controls |-> IF k = c THEN 1 ELSE 0]
          ELSE IF DoubleSchedule /\ PendingTotal + 2 <= Cap THEN [pending EXCEPT ![c] = @ + 2]
          ELSE IF DropSecondFallback /\ pending[c] > 0 THEN pending
          ELSE IF DropRapidSameSource /\ last_source[c] = src THEN pending
          ELSE IF DropRapidCrossSource /\ last_source[c] \notin {"none", src} THEN pending
          ELSE [pending EXCEPT ![c] = @ + 1]
      \* Earlier recovered taps on c may still deliver late compatibility clicks, so keep
      \* suppressed[c] intact and mark newly scheduled follow-up taps to own their own click.
      /\ late_due' = [late_due EXCEPT ![c] = @ + 1]
      /\ suppressed' = [suppressed EXCEPT ![c] = IF ClearOnFollowUpTap THEN 0 ELSE @]
      /\ follow_pending' =
          IF CancelOnBegan THEN [k \in Controls |-> IF k = c /\ suppressed[c] > 0 THEN 1 ELSE 0]
          ELSE IF suppressed[c] > 0 /\ pending'[c] > pending[c] THEN
            [follow_pending EXCEPT ![c] = @ + (pending'[c] - pending[c])]
          ELSE follow_pending
      /\ expired' = [expired EXCEPT ![c] = FALSE]
      /\ UNCHANGED <<clicks, hidden, swallowed_key, swallowed_mouse,
                     swallowed_other, swallowed_fresh>>

\* Recovery wait expires for one pending tap on c: fires synthetic click and arms suppression.
Recover(c) ==
    /\ pending[c] > 0
    /\ pending' =
        IF CancelOnSynthetic THEN [k \in Controls |-> 0]
        ELSE [pending EXCEPT ![c] = @ - 1]
    /\ follow_pending' =
        IF CancelOnSynthetic THEN [k \in Controls |-> 0]
        ELSE [follow_pending EXCEPT ![c] = 0]
    /\ clicks' = [clicks EXCEPT ![c] = @ + 1]
    /\ suppressed' =
        IF NoLateSuppress THEN suppressed
        ELSE IF EvictSuppressed /\ suppressed[1] + suppressed[2] >= Cap /\
                \E k \in Controls : k # c /\ suppressed[k] > 0 THEN
          LET k == CHOOSE x \in Controls : x # c /\ suppressed[x] > 0 IN
          [suppressed EXCEPT ![k] = @ - 1, ![c] = @ + 1]
        ELSE [suppressed EXCEPT ![c] = @ + 1]
    /\ expired' = [expired EXCEPT ![c] = FALSE]
    /\ UNCHANGED <<taps, late_due, hidden, last_source, swallowed_key, swallowed_mouse,
                   swallowed_other, swallowed_fresh>>

\* Browser delivers a compatibility click for an earlier tap on c within the window.
NativeClick(c) ==
    /\ late_due[c] > 0
    /\ late_due' = [late_due EXCEPT ![c] = @ - 1]
    /\ IF follow_pending[c] > 0 THEN
         /\ clicks' = [clicks EXCEPT ![c] = @ + 1]
         /\ pending' =
              IF CancelAllOnClick THEN [k \in Controls |-> 0]
              ELSE IF pending[c] > 0 THEN [pending EXCEPT ![c] = @ - 1]
              ELSE pending
         /\ follow_pending' =
              IF CancelAllOnClick THEN [k \in Controls |-> 0]
              ELSE [follow_pending EXCEPT ![c] = @ - 1]
         /\ UNCHANGED <<suppressed, swallowed_other>>
       ELSE IF suppressed[c] > 0 THEN
         /\ suppressed' = [suppressed EXCEPT ![c] = @ - 1]
         /\ UNCHANGED <<clicks, pending, follow_pending, swallowed_other>>
       ELSE IF SuppressOther /\ \E k \in Controls : k # c /\ suppressed[k] > 0 THEN
         /\ LET k == CHOOSE x \in Controls : x # c /\ suppressed[x] > 0 IN
            suppressed' = [suppressed EXCEPT ![k] = @ - 1]
         /\ swallowed_other' = TRUE
         /\ UNCHANGED <<clicks, pending, follow_pending>>
       ELSE
         /\ clicks' = [clicks EXCEPT ![c] = @ + 1]
         /\ pending' =
              IF CancelAllOnClick THEN [k \in Controls |-> 0]
              ELSE IF pending[c] > 0 THEN [pending EXCEPT ![c] = @ - 1]
              ELSE pending
         /\ follow_pending' =
              IF CancelAllOnClick THEN [k \in Controls |-> 0]
              ELSE follow_pending
         /\ UNCHANGED <<suppressed, swallowed_other>>
    /\ UNCHANGED <<taps, expired, hidden, last_source, swallowed_key, swallowed_mouse, swallowed_fresh>>

\* A cached-Home touch click replayed synthetically (detail = 0) delivers the tap's click and
\* must cancel its pending recovery so the timer does not activate the control a second time.
HomeReplayClick(c) ==
    /\ late_due[c] > 0
    /\ pending[c] > 0
    /\ late_due' = [late_due EXCEPT ![c] = @ - 1]
    /\ clicks' = [clicks EXCEPT ![c] = @ + 1]
    /\ pending' = IF IgnoreHomeReplay THEN pending ELSE [pending EXCEPT ![c] = @ - 1]
    /\ follow_pending' =
        IF IgnoreHomeReplay \/ follow_pending[c] = 0 THEN follow_pending
        ELSE [follow_pending EXCEPT ![c] = @ - 1]
    /\ UNCHANGED <<taps, suppressed, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A cached-Home mouse or Pencil click replayed plainly (detail = 0) must not cancel an
\* unrelated pending touch recovery on control c.
HomeMouseReplay(c) ==
    /\ IF CancelPendingOnHomeMouse /\ pending[c] > 0 THEN
         /\ pending' = [pending EXCEPT ![c] = @ - 1]
         /\ follow_pending' =
              IF follow_pending[c] > pending[c] - 1 THEN [follow_pending EXCEPT ![c] = @ - 1]
              ELSE follow_pending
       ELSE UNCHANGED <<pending, follow_pending>>
    /\ UNCHANGED <<taps, clicks, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A pending touch recovery firing while cached Home holds a newer mouse or Pencil click
\* must not overwrite and swallow that held click.
RecoverDuringHomeMouse(c) ==
    /\ pending[c] > 0
    /\ swallowed_mouse' = IF OverwriteHeldHomeMouse THEN TRUE ELSE swallowed_mouse
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, suppressed, late_due, expired, hidden,
                   last_source, swallowed_key, swallowed_other, swallowed_fresh>>

\* Browser drops one native click for a tap that still has a pending recovery on c.
DropBeforeRecover(c) ==
    /\ late_due[c] > 0
    /\ pending[c] > 0
    /\ late_due' = [late_due EXCEPT ![c] = @ - 1]
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, suppressed, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* Keyboard click (detail = 0) on control c must never be suppressed or cancel pending recovery.
KeyboardClick(c) ==
    /\ IF SuppressKeyboard /\ suppressed[c] > 0 THEN
         /\ suppressed' = [suppressed EXCEPT ![c] = @ - 1]
         /\ swallowed_key' = TRUE
         /\ UNCHANGED <<pending, follow_pending>>
       ELSE IF CancelPendingOnKey /\ pending[c] > 0 THEN
         /\ pending' = [pending EXCEPT ![c] = @ - 1]
         /\ follow_pending' =
              IF follow_pending[c] > pending[c] - 1 THEN [follow_pending EXCEPT ![c] = @ - 1]
              ELSE follow_pending
         /\ UNCHANGED <<suppressed, swallowed_key>>
       ELSE UNCHANGED <<suppressed, swallowed_key, pending, follow_pending>>
    /\ UNCHANGED <<taps, clicks, late_due, expired, hidden, last_source,
                   swallowed_mouse, swallowed_other, swallowed_fresh>>

\* Native mouse or Pencil click on control c must never be suppressed or cancel pending recovery.
MouseClick(c) ==
    /\ IF SwallowMouse /\ suppressed[c] > 0 THEN
         /\ suppressed' = [suppressed EXCEPT ![c] = @ - 1]
         /\ swallowed_mouse' = TRUE
         /\ UNCHANGED <<pending, follow_pending>>
       ELSE IF CancelPendingOnMouse /\ pending[c] > 0 THEN
         /\ pending' = [pending EXCEPT ![c] = @ - 1]
         /\ follow_pending' =
              IF follow_pending[c] > pending[c] - 1 THEN [follow_pending EXCEPT ![c] = @ - 1]
              ELSE follow_pending
         /\ UNCHANGED <<suppressed, swallowed_mouse>>
       ELSE UNCHANGED <<suppressed, swallowed_mouse, pending, follow_pending>>
    /\ UNCHANGED <<taps, clicks, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_other, swallowed_fresh>>

\* Bounded ghost-click window for c expires when no pending recovery remains on c.
GhostExpire(c) ==
    /\ pending[c] = 0
    /\ (suppressed[c] > 0 \/ late_due[c] > 0)
    /\ late_due' = [late_due EXCEPT ![c] = 0]
    /\ expired' = [expired EXCEPT ![c] = TRUE]
    /\ suppressed' = [suppressed EXCEPT ![c] = IF KeepSuppressForever THEN @ ELSE 0]
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* Fresh click on c after the ghost window expired must never be swallowed.
FreshClick(c) ==
    /\ expired[c]
    /\ late_due[c] = 0
    /\ pending[c] = 0
    /\ IF suppressed[c] > 0 THEN
         /\ suppressed' = [suppressed EXCEPT ![c] = @ - 1]
         /\ swallowed_fresh' = TRUE
       ELSE UNCHANGED <<suppressed, swallowed_fresh>>
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other>>

\* A touch lifted while another pointer (e.g. mouse or Pencil) is held is not a lone tap.
TapBesidePointer(c) ==
    /\ ~hidden
    /\ PendingTotal < Cap
    /\ pending' = IF RecoverBesidePointer THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A touch started before hiding is cancelled by Hide and must not schedule after return.
StaleLiftAfterHide(c) ==
    /\ hidden
    /\ PendingTotal < Cap
    /\ pending' = IF KeepTouchOnHide THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A touch interrupted by a top-level window blur is reset and must not schedule on late lift.
StaleLiftAfterBlur(c) ==
    /\ ~hidden
    /\ PendingTotal < Cap
    /\ pending' = IF KeepTouchOnBlur THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A touch dragged past slop on pointermove is not a tap, even if touchmove is absent
\* and touchend arrives near the starting point (with or without an earlier pointerup).
DragLiftFallback(c) ==
    /\ ~hidden
    /\ PendingTotal < Cap
    /\ pending' = IF RecoverPointerDrag THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A delayed opposite-source lift for an already-recovered tap stays deduplicated across
\* the recovery and ghost-click windows instead of scheduling a second recovery.
LateLift(c) ==
    /\ ~hidden
    /\ suppressed[c] > 0
    /\ PendingTotal < Cap
    /\ pending' = IF ExpireSeenBeforeLift THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* Even after the ghost-click window expires, a stalled opposite-source lift from that same
\* physical tap still matches by event timeline and must not schedule a second recovery.
LateLiftAfterGhost(c) ==
    /\ ~hidden
    /\ suppressed[c] = 0
    /\ expired[c]
    /\ PendingTotal < Cap
    /\ pending' = IF ExpireSeenAfterGhost THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A drag starting on a recovered control is not a tap and must keep its ghost-click guard.
Drag(c) ==
    /\ ~hidden
    /\ suppressed[c] > 0
    /\ suppressed' = [suppressed EXCEPT ![c] = IF ClearOnDrag THEN 0 ELSE @]
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

\* A touch beginning outside any control must not clear any control's ghost-click guard.
BlankTouch ==
    /\ ~hidden
    /\ \E c \in Controls : suppressed[c] > 0
    /\ suppressed' = IF ClearOnBlank THEN [c \in Controls |-> 0] ELSE suppressed
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

Hide ==
    /\ ~hidden
    /\ hidden' = TRUE
    /\ pending' = [c \in Controls |-> 0]
    /\ follow_pending' = [c \in Controls |-> 0]
    /\ late_due' = [c \in Controls |-> 0]
    /\ expired' = [c \in Controls |-> expired[c] \/ suppressed[c] > 0]
    /\ last_source' = [c \in Controls |-> "none"]
    /\ suppressed' = [c \in Controls |-> IF KeepSuppressForever THEN suppressed[c] ELSE 0]
    /\ UNCHANGED <<taps, clicks, swallowed_key, swallowed_mouse,
                   swallowed_other, swallowed_fresh>>

Next ==
    \/ \E c \in Controls :
        \/ TapEnd(c)
        \/ Recover(c)
        \/ NativeClick(c)
        \/ HomeReplayClick(c)
        \/ HomeMouseReplay(c)
        \/ RecoverDuringHomeMouse(c)
        \/ DropBeforeRecover(c)
        \/ KeyboardClick(c)
        \/ MouseClick(c)
        \/ GhostExpire(c)
        \/ FreshClick(c)
        \/ Drag(c)
        \/ TapBesidePointer(c)
        \/ StaleLiftAfterHide(c)
        \/ StaleLiftAfterBlur(c)
        \/ DragLiftFallback(c)
        \/ LateLift(c)
        \/ LateLiftAfterGhost(c)
    \/ BlankTouch
    \/ Hide

Spec == Init /\ [][Next]_vars

PendingBounded == PendingTotal <= Cap
NoDoubleClick == \A c \in Controls : clicks[c] <= taps[c]
NoLostTap == \A c \in Controls : (pending[c] = 0 /\ late_due[c] = 0 /\ ~hidden) => clicks[c] = taps[c]
NoSwallowedKeyboard == ~swallowed_key
NoSwallowedMouse == ~swallowed_mouse
NoSwallowedOther == ~swallowed_other
NoSwallowedAfterExpiry == ~swallowed_fresh
=============================================================================
