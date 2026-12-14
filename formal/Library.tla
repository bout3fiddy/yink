----------------------------- MODULE Library -----------------------------
EXTENDS Naturals
\* Two projects, A initially holds B. Two clients, one with an old origin.
CONSTANTS AllowCycle, DeleteContents, IgnoreOrigin
VARIABLES a, b, parent, filed, live
vars == <<a,b,parent,filed,live>>
Init == /\ a = TRUE /\ b = TRUE /\ parent = "A" /\ filed = "loose" /\ live = TRUE
Place(dest) == /\ live /\ filed' = dest /\ UNCHANGED <<a,b,parent,live>>
FileA == /\ a /\ Place("A")
FileB == /\ b /\ Place("B")
Unfile == /\ live /\ Place("loose")
Stale == /\ live /\ filed # "loose" /\ a
         /\ IF IgnoreOrigin THEN Place("A") ELSE UNCHANGED vars
Lift == /\ b /\ parent' = "loose" /\ UNCHANGED <<a,b,filed,live>>
Nest == /\ a /\ b /\ parent' = "A" /\ UNCHANGED <<a,b,filed,live>>
Cycle == /\ a /\ b /\ parent = "A"
         /\ parent' = IF AllowCycle THEN "cycle" ELSE parent
         /\ UNCHANGED <<a,b,filed,live>>
DropA == /\ a /\ a' = FALSE /\ parent' = "loose"
         /\ filed' = IF filed = "A" THEN "loose" ELSE filed
         /\ live' = (live /\ ~(DeleteContents /\ filed = "A")) /\ UNCHANGED b
DropB == /\ b /\ b' = FALSE /\ parent' = "loose"
         /\ filed' = (IF filed = "B" THEN parent ELSE filed) /\ UNCHANGED <<a,live>>
Delete == /\ live /\ live' = FALSE /\ filed' = "loose" /\ UNCHANGED <<a,b,parent>>
Reopen == UNCHANGED vars
Next == FileA \/ FileB \/ Unfile \/ Stale \/ Lift \/ Nest \/ Cycle \/ DropA \/ DropB \/ Delete \/ Reopen
Spec == Init /\ [][Next]_vars
Tree == /\ parent \in {"loose","A"} /\ (parent = "A" => a /\ b)
        /\ (filed = "A" => a /\ live) /\ (filed = "B" => b /\ live)
Survives == [][(a # a' \/ b # b') => live' = live]_vars
StaleRefused == [][Stale => filed' = filed]_vars
=============================================================================
