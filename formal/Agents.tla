----------------------------- MODULE Agents -----------------------------
EXTENDS Naturals
\* Each agent may wait on one other agent. Incoming asks include the ones
\* still in the listener queue. Each was initiated independently at depth one.
CONSTANTS Count, ShortWalk, LoseQueue
Ids == 1..Count
VARIABLES waits, taken
vars == <<waits,taken>>
Init == /\ waits = [i \in Ids |-> 0] /\ taken = {}
RECURSIVE Walk(_,_,_)
Walk(start, steps, graph) ==
    IF steps = 0 \/ graph[start] = 0 THEN {}
    ELSE {graph[start]} \cup Walk(graph[start],steps-1,graph)
Visible == [i \in Ids |-> IF LoseQueue /\ i \notin taken THEN 0 ELSE waits[i]]
Ask(i,j) == /\ i # j /\ waits[i] = 0
            /\ i \notin Walk(j,IF ShortWalk THEN 3 ELSE Count,Visible)
            /\ waits' = [waits EXCEPT ![i] = j]
            /\ UNCHANGED taken
Deliver(i) == /\ waits[i] # 0 /\ i \notin taken
              /\ taken' = taken \cup {i} /\ UNCHANGED waits
Answer(i) == /\ i \in taken /\ waits[i] # 0 /\ waits[waits[i]] = 0
             /\ taken' = taken \ {i} /\ waits' = [waits EXCEPT ![i] = 0]
Stop(i) == /\ waits[i] # 0
           /\ taken' = taken \ {i} /\ waits' = [waits EXCEPT ![i] = 0]
Next == \E i \in Ids : (\E j \in Ids : Ask(i,j)) \/ Deliver(i) \/ Answer(i) \/ Stop(i)
Spec == Init /\ [][Next]_vars
\* Independent cycle oracle. Every nonempty set has a member waiting outside it.
NoRing == \A group \in SUBSET Ids : group # {} => \E i \in group : waits[i] \notin group
Held == \A i \in taken : waits[i] # 0
NoBlockedLeaves == (\E i \in Ids : waits[i] # 0) =>
                   \E j \in Ids : waits[j] # 0 /\ waits[waits[j]] = 0
=============================================================================
