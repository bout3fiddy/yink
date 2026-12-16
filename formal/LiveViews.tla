------------------------------ MODULE LiveViews ------------------------------
EXTENDS Naturals
\* Two local previews. A shape's source is durable. A build, focus and fields
\* belong to this particular Play on this device. A revision toggles on edit.
CONSTANTS LateBuild, LateStop, KeepOld, LeakPage, DoubleInput, LoseField, PublishEvent
VARIABLES revision, issued, phase, pinned, enabled, field, away, late, view
vars == <<revision,issued,phase,pinned,enabled,field,away,late,view>>
Ids == 1..2
Off == <<0,0>>
Idle == <<"idle","idle">>
Init ==
  /\ revision = Off /\ issued = Off /\ phase = Idle /\ pinned = Off
  /\ enabled = Off /\ field = Off /\ away = FALSE /\ late = FALSE /\ view = FALSE

Play(i) ==
  /\ ~away /\ phase[i] = "idle" /\ issued[i] < 2
  /\ issued' = [issued EXCEPT ![i] = @ + 1]
  /\ phase' = [phase EXCEPT ![i] = "building"]
  /\ pinned' = [pinned EXCEPT ![i] = revision[i]]
  /\ UNCHANGED <<revision,enabled,field,away,late,view>>

\* Any earlier Play may still have queued a result, failure or Stop.
Build(i,g) ==
  /\ g \in 1..issued[i]
  /\ LET current == phase[i] = "building" /\ g = issued[i] IN
     /\ phase' = IF current \/ (LateBuild /\ phase[i] = "building") THEN [phase EXCEPT ![i] = "live"] ELSE phase
     /\ late' = IF current THEN late ELSE ~late
  /\ UNCHANGED <<revision,issued,pinned,enabled,field,away,view>>

Clear(i) ==
  /\ phase' = [phase EXCEPT ![i] = "idle"]
  /\ enabled' = [enabled EXCEPT ![i] = 0]
  /\ field' = [field EXCEPT ![i] = 0]
  /\ pinned' = [pinned EXCEPT ![i] = 0]

\* Stop, failure and deletion all dispose the document. Deleting and
\* recreating a shape at the same id permits a new Play, never an old result.
Stop(i,g) ==
  /\ g \in 1..issued[i]
  /\ LET current == g = issued[i] /\ phase[i] # "idle" IN
     /\ IF current \/ LateStop THEN Clear(i) ELSE UNCHANGED <<phase,enabled,field,pinned>>
     /\ late' = IF current THEN late ELSE ~late
  /\ UNCHANGED <<revision,issued,away,view>>

Edit(i) ==
  /\ ~away /\ revision' = [revision EXCEPT ![i] = 1 - @]
  /\ IF KeepOld THEN UNCHANGED <<phase,enabled,field,pinned>> ELSE Clear(i)
  /\ UNCHANGED <<issued,away,late,view>>

Focus(i) ==
  /\ phase[i] = "live"
  /\ enabled' = [j \in Ids |-> IF j = i THEN 1 ELSE IF DoubleInput THEN enabled[j] ELSE 0]
  /\ UNCHANGED <<revision,issued,phase,pinned,field,away,late,view>>

Board ==
  /\ enabled' = Off
  /\ UNCHANGED <<revision,issued,phase,pinned,field,away,late,view>>

LocalEvent(i) ==
  /\ enabled[i] = 1
  /\ field' = [field EXCEPT ![i] = 1 - @]
  /\ revision' = IF PublishEvent THEN [revision EXCEPT ![i] = 1 - @] ELSE revision
  /\ pinned' = IF PublishEvent THEN [pinned EXCEPT ![i] = 1 - @] ELSE pinned
  /\ UNCHANGED <<issued,phase,enabled,away,late,view>>

\* Zoom, resize and translation each change a view without a new Play.
Geometry ==
  /\ view' = ~view
  /\ field' = IF LoseField THEN Off ELSE field
  /\ UNCHANGED <<revision,issued,phase,pinned,enabled,away,late>>

Page ==
  /\ away' = ~away
  /\ IF LeakPage THEN UNCHANGED <<phase,enabled,field,pinned>>
     ELSE /\ phase' = Idle /\ enabled' = Off /\ field' = Off /\ pinned' = Off
  /\ UNCHANGED <<revision,issued,late,view>>

Next == Board \/ Geometry \/ Page \/
        (\E i \in Ids: Play(i) \/ Edit(i) \/ Focus(i) \/ LocalEvent(i)
                     \/ (\E g \in 1..2: Build(i,g) \/ Stop(i,g)))
Spec == Init /\ [][Next]_vars
OneTarget == enabled[1] + enabled[2] <= 1
Clean == /\ (away => phase = Idle)
         /\ \A i \in Ids: phase[i] # "live" => enabled[i] = 0 /\ field[i] = 0
Current == \A i \in Ids: phase[i] # "idle" => pinned[i] = revision[i]
NoStale == [][late' # late => UNCHANGED <<phase,pinned,enabled,field>>]_vars
Stable == [][view' # view => UNCHANGED <<phase,field,enabled>>]_vars
Private == [][(\E i \in Ids: LocalEvent(i)) => UNCHANGED revision]_vars
=============================================================================
