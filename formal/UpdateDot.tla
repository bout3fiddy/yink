----------------------------- MODULE UpdateDot -----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS KeepOld, BothAsk, AcceptLate
VARIABLES visit, views, pending, late, settled, stale
vars == <<visit, views, pending, late, settled, stale>>
Init == /\ visit = 0 /\ views = 0 /\ pending = {} /\ late = {}
        /\ settled = FALSE /\ stale = FALSE
Turn == /\ visit < 3 /\ visit' = visit + 1 /\ views' \in 0..2
        /\ settled' = (views' > 0 /\ settled)
        /\ LET waiting == views' > 0 /\ ~settled'
               next == IF waiting THEN {visit'} ELSE {}
           IN /\ pending' = IF KeepOld /\ views' > 0 /\ pending # {} THEN pending
                            ELSE IF BothAsk /\ views' = 2 /\ waiting
                                 THEN next \cup {0} ELSE next
        /\ late' = late \cup (pending \ pending')
        /\ UNCHANGED stale
Reply == /\ pending # {} /\ settled' = TRUE /\ pending' = {}
         /\ UNCHANGED <<visit, views, late, stale>>
Callback == /\ \E id \in late : late' = late \ {id}
            /\ stale' = (stale \/ AcceptLate)
            /\ UNCHANGED <<visit, views, pending, settled>>
End == /\ visit = 3 /\ pending = {} /\ late = {} /\ UNCHANGED vars
Next == Turn \/ Reply \/ Callback \/ End
Spec == Init /\ [][Next]_vars /\ WF_vars(Reply) /\ WF_vars(Callback)
Owned == pending \subseteq {0, visit} /\ (views = 0 => pending = {})
Shared == Cardinality(pending) = IF views > 0 /\ ~settled THEN 1 ELSE 0
Current == ~stale
Finished == (visit = 3) ~> (pending = {} /\ late = {})
============================================================================
