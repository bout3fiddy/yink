------------------------------- MODULE Starts -------------------------------
EXTENDS Naturals, FiniteSets
\* An agent offers to start another on another board. The person presses Start, perhaps on two
\* devices. The computer saves the start, launches a host, and once its agent has joined hands
\* it the task, under the request id saved with the start. The computer can stop at any step
\* and carries on from the file. A start nobody joins in time fails, and can be pressed again.
CONSTANTS Presses, PressTwice, FreshId, LateTask, Forgets
VARIABLES saved, id, hosts, joined, board, up, copies, fails
vars == <<saved, id, hosts, joined, board, up, copies, fails>>
\* `hosts` are the launches made, `joined` those whose agent came, each by its start.
Init == /\ saved = "none" /\ id = 0 /\ hosts = {} /\ joined = {} /\ board = {}
        /\ up = TRUE /\ copies = 0 /\ fails = 0
Pressable == IF PressTwice THEN {"none", "failed", "starting"} ELSE {"none", "failed"}
Press == /\ up /\ id < Presses /\ saved \in Pressable
         /\ id' = id + 1 /\ saved' = "starting" /\ hosts' = hosts \union {id + 1}
         /\ UNCHANGED <<joined, board, up, copies, fails>>
Join == \E one \in hosts \ joined :
          /\ joined' = joined \union {one}
          /\ UNCHANGED <<saved, id, hosts, board, up, copies, fails>>
\* The task goes to the board, then the file says so. A stop between the two hands it again.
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
\* Forgets: a computer back up that leaves alone what it was starting.
Back == /\ ~up /\ up' = ~Forgets
        /\ UNCHANGED <<saved, id, hosts, joined, board, copies, fails>>
Done == saved = "sent" /\ UNCHANGED vars
Next == Press \/ Join \/ Hand \/ Late \/ Stop \/ Back \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Back) /\ SF_vars(Hand) /\ SF_vars(Late)
\* One task, whatever is pressed twice or interrupted; and an agent for each press that counts.
Once == Cardinality(board) <= 1
OneAgent == Cardinality(hosts) <= fails + 1
Settles == saved = "starting" ~> saved \in {"sent", "failed"}
=============================================================================
