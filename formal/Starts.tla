------------------------------- MODULE Starts -------------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Presses, PressTwice, FreshId, LateTask, Forgets
VARIABLES saved, id, hosts, joined, board, up, copies, fails
vars == <<saved, id, hosts, joined, board, up, copies, fails>>
Init == /\ saved = "none" /\ id = 0 /\ hosts = {} /\ joined = {} /\ board = {}
        /\ up = TRUE /\ copies = 0 /\ fails = 0
Pressable == IF PressTwice THEN {"none", "failed", "starting"} ELSE {"none", "failed"}
Press == /\ up /\ id < Presses /\ saved \in Pressable
         /\ id' = id + 1 /\ saved' = "starting" /\ hosts' = hosts \union {id + 1}
         /\ UNCHANGED <<joined, board, up, copies, fails>>
Join == \E one \in hosts \ joined :
          /\ joined' = joined \union {one}
          /\ UNCHANGED <<saved, id, hosts, board, up, copies, fails>>
Hand == /\ up /\ copies < 3
        /\ \E one \in joined :
             /\ (saved = "starting" /\ one = id) \/ (LateTask /\ saved # "none")
             /\ copies' = copies + 1
             /\ board' = board \union {[start |-> one, key |-> IF FreshId THEN copies ELSE 0]}
        /\ \/ saved' = "sent" /\ up' = TRUE
           \/ saved' = saved /\ up' = FALSE /\ copies < 2
        /\ UNCHANGED <<id, hosts, joined, fails>>
Late == /\ up /\ saved = "starting" /\ id \notin joined /\ saved' = "failed"
        /\ fails' = fails + 1 /\ UNCHANGED <<id, hosts, joined, board, up, copies>>
Stop == /\ up /\ saved = "starting" /\ copies = 0 /\ up' = FALSE
        /\ UNCHANGED <<saved, id, hosts, joined, board, copies, fails>>
Back == /\ ~up /\ up' = ~Forgets
        /\ UNCHANGED <<saved, id, hosts, joined, board, copies, fails>>
Done == saved = "sent" /\ UNCHANGED vars
Next == Press \/ Join \/ Hand \/ Late \/ Stop \/ Back \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Back) /\ SF_vars(Hand) /\ SF_vars(Late)
Once == Cardinality(board) <= 1
OneAgent == Cardinality(hosts) <= fails + 1
Settles == saved = "starting" ~> saved \in {"sent", "failed"}
=============================================================================
