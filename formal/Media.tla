----------------------------- MODULE Media -----------------------------
EXTENDS Naturals
\* A single content-addressed video. A canvas shape and two independent
\* requests can share it. The last request to close may release its bytes.
CONSTANTS SweepNamed, DropShared, ExposePart
VARIABLES file, owners, shown, old, ack
vars == <<file,owners,shown,old,ack>>
Init == /\ file = "missing" /\ owners = {} /\ shown = FALSE /\ old = FALSE /\ ack = FALSE
Start == /\ file = "missing" /\ file' = "partial" /\ old' = FALSE
         /\ UNCHANGED <<owners,shown,ack>>
Finish == /\ file = "partial" /\ file' = "ready" /\ ack' = TRUE
          /\ old' = FALSE /\ UNCHANGED <<owners,shown>>
Open(i) == /\ file = "ready" \/ (ExposePart /\ file = "partial")
           /\ owners' = owners \cup {i} /\ UNCHANGED <<file,shown,old,ack>>
Show == /\ file = "ready" /\ shown' = ~shown /\ UNCHANGED <<file,owners,old,ack>>
Remove == /\ file' = "missing" /\ ack' = FALSE
Close(i) ==
    /\ i \in owners /\ owners' = owners \ {i}
    /\ IF DropShared \/ (owners' = {} /\ ~shown) THEN Remove ELSE UNCHANGED <<file,ack>>
    /\ UNCHANGED <<shown,old>>
Wait == /\ old' = TRUE /\ UNCHANGED <<file,owners,shown,ack>>
Sweep == /\ old /\ (SweepNamed \/ (owners = {} /\ ~shown)) /\ Remove
         /\ UNCHANGED <<owners,shown,old>>
Crash == UNCHANGED vars
Next == Start \/ Finish \/ Show \/ Wait \/ Sweep \/ Crash
        \/ \E i \in 1..2 : Open(i) \/ Close(i)
Spec == Init /\ [][Next]_vars
Available == (shown \/ owners # {}) => file = "ready" /\ ack
Complete == ack = (file = "ready")
NoEarlyLoss == [][(ack /\ ~ack') => old \/ owners # {}]_vars
=============================================================================
