---------------------------- MODULE TouchWake ----------------------------
EXTENDS Naturals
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

HomeMouseReplay(c) ==
    /\ IF CancelPendingOnHomeMouse /\ pending[c] > 0 THEN
         /\ pending' = [pending EXCEPT ![c] = @ - 1]
         /\ follow_pending' =
              IF follow_pending[c] > pending[c] - 1 THEN [follow_pending EXCEPT ![c] = @ - 1]
              ELSE follow_pending
       ELSE UNCHANGED <<pending, follow_pending>>
    /\ UNCHANGED <<taps, clicks, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

RecoverDuringHomeMouse(c) ==
    /\ pending[c] > 0
    /\ swallowed_mouse' = IF OverwriteHeldHomeMouse THEN TRUE ELSE swallowed_mouse
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, suppressed, late_due, expired, hidden,
                   last_source, swallowed_key, swallowed_other, swallowed_fresh>>

DropBeforeRecover(c) ==
    /\ late_due[c] > 0
    /\ pending[c] > 0
    /\ late_due' = [late_due EXCEPT ![c] = @ - 1]
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, suppressed, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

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

GhostExpire(c) ==
    /\ pending[c] = 0
    /\ (suppressed[c] > 0 \/ late_due[c] > 0)
    /\ late_due' = [late_due EXCEPT ![c] = 0]
    /\ expired' = [expired EXCEPT ![c] = TRUE]
    /\ suppressed' = [suppressed EXCEPT ![c] = IF KeepSuppressForever THEN @ ELSE 0]
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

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

TapBesidePointer(c) ==
    /\ ~hidden
    /\ PendingTotal < Cap
    /\ pending' = IF RecoverBesidePointer THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

StaleLiftAfterHide(c) ==
    /\ hidden
    /\ PendingTotal < Cap
    /\ pending' = IF KeepTouchOnHide THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

StaleLiftAfterBlur(c) ==
    /\ ~hidden
    /\ PendingTotal < Cap
    /\ pending' = IF KeepTouchOnBlur THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

DragLiftFallback(c) ==
    /\ ~hidden
    /\ PendingTotal < Cap
    /\ pending' = IF RecoverPointerDrag THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

LateLift(c) ==
    /\ ~hidden
    /\ suppressed[c] > 0
    /\ PendingTotal < Cap
    /\ pending' = IF ExpireSeenBeforeLift THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

LateLiftAfterGhost(c) ==
    /\ ~hidden
    /\ suppressed[c] = 0
    /\ expired[c]
    /\ PendingTotal < Cap
    /\ pending' = IF ExpireSeenAfterGhost THEN [pending EXCEPT ![c] = @ + 1] ELSE pending
    /\ UNCHANGED <<taps, clicks, follow_pending, suppressed, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

Drag(c) ==
    /\ ~hidden
    /\ suppressed[c] > 0
    /\ suppressed' = [suppressed EXCEPT ![c] = IF ClearOnDrag THEN 0 ELSE @]
    /\ UNCHANGED <<taps, clicks, pending, follow_pending, late_due, expired, hidden, last_source,
                   swallowed_key, swallowed_mouse, swallowed_other, swallowed_fresh>>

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
