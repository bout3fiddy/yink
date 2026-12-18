----------------------------- MODULE Gestures -----------------------------
EXTENDS Integers
\* Two contacts. The SDK can still be pinching after a pointer vanished.
\* A new primary pointer supersedes the old stream even if ids are reused.
CONSTANTS KeepPan, LateHold, StickyZoom, IgnoreRest, CarrySpeed
VARIABLES owner, fingers, timer, zoom, panning, focus
VARIABLES prior, last, lift, checked
contacts == <<owner,fingers,timer,zoom,panning,focus>>
swipe == <<prior,last,lift,checked>>
vars == <<contacts, swipe>>
Idle == /\ owner = "free" /\ fingers = {} /\ timer = FALSE /\ zoom = FALSE /\ panning = FALSE
Down == [x |-> 0, ms |-> 0]
Start == prior = Down /\ last = Down /\ lift = 0 /\ checked = FALSE
Init == Idle /\ focus = TRUE /\ Start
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

\* Home, one horizontal pull. Keep two timestamped positions. At release
\* even the time spent motionless counts. The spring has no vote.
Pull ==
    /\ last = Down /\ last' \in [x : {44, 60, 88, 100}, ms : {8, 16, 100}]
    /\ UNCHANGED <<prior, lift, checked>>
Slide ==
    /\ last # Down /\ prior = Down /\ lift = 0
    /\ prior' = last
    /\ \E dx \in {-8, 0, 4, 16}, dt \in {8, 80, 200} :
         last' = [x |-> last.x + dx, ms |-> last.ms + dt]
    /\ UNCHANGED <<lift, checked>>
Elapsed(ms) == IF ms - prior.ms < 8 THEN 8 ELSE ms - prior.ms
Decide ==
    /\ last # Down /\ lift = 0 /\ UNCHANGED <<prior, last>>
    /\ \E age \in {0, 14, 79, 80, 1000} : lift' = last.ms + age
    /\ LET stopped == ~IgnoreRest /\ lift' - last.ms >= 80
           dt == Elapsed(IF IgnoreRest /\ lift' - last.ms >= 80 THEN last.ms ELSE lift')
           dx == last.x - prior.x
           \* A quarter of a previous estimate weighted by three quarters.
           carry == CarrySpeed /\ prior # Down /\ last.ms - prior.ms >= 80
           fast == IF carry THEN 5 * (16 * prior.ms * dx + 3 * prior.x * dt)
                                  > 3 * 16 * prior.ms * dt
                   ELSE 5 * dx > 3 * dt
       IN checked' = IF stopped THEN last.x >= 88
                     ELSE 10 * dx > -3 * dt /\ (last.x >= 88 \/ (last.x > 44 /\ fast))
Reset == lift # 0 /\ prior' = Down /\ last' = Down /\ lift' = 0 /\ checked' = FALSE
Next == \/ Start /\ (Primary \/ Move \/ Hold \/ Second \/ Blur \/ Return \/ Release)
                 /\ UNCHANGED swipe
        \/ Idle /\ focus /\ (Pull \/ Slide \/ Decide \/ Reset) /\ UNCHANGED contacts
Spec == Init /\ [][Next]_vars
PanOnly == panning = (owner = "pan")
CanHold == timer => owner = "press" /\ fingers = {1}
Recovered == ~focus => Idle
Exclusive == /\ (owner = "free") = (fingers = {})
             /\ (owner = "pinch") = (fingers = {1,2})
             /\ (focus => zoom = (owner = "pinch"))
NoTapAfterPinch == [][owner = "pinch" /\ Release => owner' = "drain"]_vars
Rested == lift # 0 /\ lift - last.ms >= 80 => checked = (last.x >= 88)
Timed ==
    lift # 0 /\ lift - last.ms < 80 =>
      LET dx == last.x - prior.x
          ms == Elapsed(lift)
      IN checked = IF last.x >= 88 THEN 10 * dx > -3 * ms
                   ELSE last.x > 44 /\ 10 * dx > 6 * ms
=============================================================================
