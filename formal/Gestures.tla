----------------------------- MODULE Gestures -----------------------------
EXTENDS Naturals
\* Two contacts. The SDK can still be pinching after a pointer vanished.
\* A new primary pointer supersedes the old stream even if ids are reused.
CONSTANTS KeepPan, LateHold, StickyZoom
VARIABLES owner, fingers, timer, zoom, panning, focus
vars == <<owner,fingers,timer,zoom,panning,focus>>
Idle == /\ owner = "free" /\ fingers = {} /\ timer = FALSE /\ zoom = FALSE /\ panning = FALSE
Init == Idle /\ focus = TRUE
Primary ==
    /\ focus /\ fingers' = {1} /\ owner' \in {"press","control","video","ink"}
    /\ timer' = (owner' = "press") /\ zoom' = FALSE /\ panning' = FALSE
    /\ UNCHANGED focus
Move ==
    /\ owner = "press" /\ owner' = "pan" /\ panning' = TRUE /\ timer' = FALSE
    /\ UNCHANGED <<fingers,zoom,focus>>
Hold ==
    /\ timer /\ owner' = "select" /\ timer' = FALSE
    /\ UNCHANGED <<fingers,panning,zoom,focus>>
Second ==
    /\ fingers = {1} /\ owner # "video"
    /\ owner' = "pinch" /\ fingers' = {1,2} /\ zoom' = TRUE
    /\ panning' = (panning /\ KeepPan) /\ timer' = (timer /\ LateHold)
    /\ UNCHANGED focus
Lift(i) ==
    /\ i \in fingers /\ fingers' = fingers \ {i}
    /\ owner' = IF fingers' = {} THEN "free" ELSE "drain"
    /\ timer' = FALSE /\ panning' = FALSE /\ zoom' = FALSE /\ UNCHANGED focus
Blur ==
    /\ focus /\ focus' = FALSE /\ owner' = "free" /\ fingers' = {}
    /\ zoom' = (StickyZoom /\ zoom) /\ panning' = FALSE /\ timer' = FALSE
Return == /\ ~focus /\ focus' = TRUE /\ UNCHANGED <<owner,fingers,timer,zoom,panning>>
Release == \E i \in fingers: Lift(i)
Next == Primary \/ Move \/ Hold \/ Second \/ Blur \/ Return \/ Release
Spec == Init /\ [][Next]_vars
PanOnly == panning = (owner = "pan")
CanHold == timer => owner = "press" /\ fingers = {1}
Recovered == ~focus => Idle
Exclusive == /\ (owner = "free") = (fingers = {})
             /\ (owner = "pinch") = (fingers = {1,2})
             /\ (focus => zoom = (owner = "pinch"))
NoTapAfterPinch == [][owner = "pinch" /\ Release => owner' = "drain"]_vars
=============================================================================
