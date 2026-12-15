----------------------------- MODULE FirstPage -----------------------------
EXTENDS Naturals
\* Pages 1 and 2 exist. Zero means absent, 3 is a page deleted while away.
\* The stage opens on the newest page, even when it shares a browser with
\* a pen. The pen prefers the confirmed opening over a local bookmark.
CONSTANTS LayOutFirst, UseBookmark, ResetTurn
VARIABLES role, kept, front, phase, page
vars == <<role, kept, front, phase, page>>
inputs == <<role, kept, front>>
Init == /\ role \in {"stage", "draw", "guest"} /\ kept \in 0..3
        /\ front \in 0..2 /\ phase = "store" /\ page = 1
Desired == CASE role = "guest" -> 1
             [] role = "stage" -> 2
             [] front # 0 -> front
             [] kept \in 1..2 -> kept
             [] OTHER -> 2
Prepare == /\ phase = "store" /\ phase' = "ready"
           /\ page' = IF UseBookmark /\ kept \in 1..2 THEN kept ELSE Desired
           /\ UNCHANGED inputs
Measure == /\ phase = "ready" \/ (phase = "store" /\ LayOutFirst)
           /\ phase' = "layout" /\ UNCHANGED <<inputs, page>>
Turn == /\ phase \in {"layout","turned"} /\ phase' = "turned" /\ page' \in 1..2
        /\ UNCHANGED inputs
Reconnect == /\ phase = "turned" /\ phase' = "reconnected"
             /\ page' = IF ResetTurn THEN Desired ELSE page
             /\ UNCHANGED inputs
End == phase = "reconnected" /\ UNCHANGED vars
Next == Prepare \/ Measure \/ Turn \/ Reconnect \/ End
Spec == Init /\ [][Next]_vars /\ WF_vars(Prepare) /\ WF_vars(Measure)
Visible == phase = "layout" => page = Desired
Local == [][Reconnect => page' = page]_vars
ReachesLayout == <>(phase = "layout")
============================================================================
