---------------------------- MODULE TouchWake ----------------------------
EXTENDS Naturals
\* Touch click recovery and bounded late compatibility-click suppression
\* (src/client/touch_wake.ts). A recovered tap suppresses at most one late
\* native compatibility click on the same control within its bounded window,
\* never swallows keyboard clicks or clicks on other controls, and clears
\* suppression on window expiry, page hide, or a new contact on that control.
CONSTANTS NoLateSuppress, SuppressKeyboard, SuppressOther, KeepSuppressForever
VARIABLES taps, clicks, pending, suppressed, late_due, expired,
          swallowed_key, swallowed_other, swallowed_fresh
vars == <<taps, clicks, pending, suppressed, late_due, expired,
          swallowed_key, swallowed_other, swallowed_fresh>>

Controls == {1, 2}
None == 0

Init ==
    /\ taps = [c \in Controls |-> 0]
    /\ clicks = [c \in Controls |-> 0]
    /\ pending = None
    /\ suppressed = [c \in Controls |-> FALSE]
    /\ late_due = [c \in Controls |-> FALSE]
    /\ expired = [c \in Controls |-> FALSE]
    /\ swallowed_key = FALSE
    /\ swallowed_other = FALSE
    /\ swallowed_fresh = FALSE

\* A lone primary touch tap begins and ends on control c (bounded to 2 per control).
TapEnd(c) ==
    /\ taps[c] < 2
    /\ pending = None
    /\ taps' = [taps EXCEPT ![c] = @ + 1]
    /\ late_due' = [late_due EXCEPT ![c] = TRUE]
    /\ pending' = c
    /\ suppressed' = [suppressed EXCEPT ![c] = IF KeepSuppressForever THEN @ ELSE FALSE]
    /\ expired' = [expired EXCEPT ![c] = FALSE]
    /\ UNCHANGED <<clicks, swallowed_key, swallowed_other, swallowed_fresh>>

\* Recovery wait expires: fires synthetic click and arms bounded suppression for c.
Recover ==
    /\ pending # None
    /\ LET c == pending IN
       /\ pending' = None
       /\ clicks' = [clicks EXCEPT ![c] = @ + 1]
       /\ suppressed' = [suppressed EXCEPT ![c] = IF NoLateSuppress THEN @ ELSE TRUE]
       /\ expired' = [expired EXCEPT ![c] = FALSE]
       /\ UNCHANGED <<taps, late_due, swallowed_key, swallowed_other, swallowed_fresh>>

\* Browser delivers a compatibility click for an earlier tap on c within the window.
NativeClick(c) ==
    /\ late_due[c]
    /\ late_due' = [late_due EXCEPT ![c] = FALSE]
    /\ IF suppressed[c] THEN
         /\ suppressed' = [suppressed EXCEPT ![c] = FALSE]
         /\ UNCHANGED <<clicks, pending, swallowed_other>>
       ELSE IF SuppressOther /\ \E k \in Controls : k # c /\ suppressed[k] THEN
         /\ LET k == CHOOSE x \in Controls : x # c /\ suppressed[x] IN
            suppressed' = [suppressed EXCEPT ![k] = FALSE]
         /\ swallowed_other' = TRUE
         /\ UNCHANGED <<clicks, pending>>
       ELSE
         /\ clicks' = [clicks EXCEPT ![c] = @ + 1]
         /\ pending' = None
         /\ UNCHANGED <<suppressed, swallowed_other>>
    /\ UNCHANGED <<taps, expired, swallowed_key, swallowed_fresh>>

\* Keyboard click (detail = 0) on control c must never be suppressed.
KeyboardClick(c) ==
    /\ IF SuppressKeyboard /\ suppressed[c] THEN
         /\ suppressed' = [suppressed EXCEPT ![c] = FALSE]
         /\ swallowed_key' = TRUE
       ELSE UNCHANGED <<suppressed, swallowed_key>>
    /\ UNCHANGED <<taps, clicks, pending, late_due, expired, swallowed_other, swallowed_fresh>>

\* Bounded ghost-click window for c expires (no late click arrived from that tap).
GhostExpire(c) ==
    /\ pending # c
    /\ (suppressed[c] \/ late_due[c])
    /\ late_due' = [late_due EXCEPT ![c] = FALSE]
    /\ expired' = [expired EXCEPT ![c] = TRUE]
    /\ suppressed' = [suppressed EXCEPT ![c] = IF KeepSuppressForever THEN @ ELSE FALSE]
    /\ UNCHANGED <<taps, clicks, pending, swallowed_key, swallowed_other, swallowed_fresh>>

\* Fresh click on c after the ghost window expired must never be swallowed.
FreshClick(c) ==
    /\ expired[c]
    /\ ~late_due[c]
    /\ pending # c
    /\ IF suppressed[c] THEN
         /\ suppressed' = [suppressed EXCEPT ![c] = FALSE]
         /\ swallowed_fresh' = TRUE
       ELSE UNCHANGED <<suppressed, swallowed_fresh>>
    /\ UNCHANGED <<taps, clicks, pending, late_due, expired, swallowed_key, swallowed_other>>

Hide ==
    /\ pending' = None
    /\ late_due' = [c \in Controls |-> FALSE]
    /\ expired' = [c \in Controls |-> expired[c] \/ suppressed[c]]
    /\ suppressed' = [c \in Controls |-> IF KeepSuppressForever THEN suppressed[c] ELSE FALSE]
    /\ UNCHANGED <<taps, clicks, swallowed_key, swallowed_other, swallowed_fresh>>

Next ==
    \/ \E c \in Controls :
        \/ TapEnd(c)
        \/ NativeClick(c)
        \/ KeyboardClick(c)
        \/ GhostExpire(c)
        \/ FreshClick(c)
    \/ Recover
    \/ Hide

Spec == Init /\ [][Next]_vars

NoDoubleClick == \A c \in Controls : clicks[c] <= taps[c]
NoSwallowedKeyboard == ~swallowed_key
NoSwallowedOther == ~swallowed_other
NoSwallowedAfterExpiry == ~swallowed_fresh
=============================================================================
