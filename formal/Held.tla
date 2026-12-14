----------------------------- MODULE Held -----------------------------
EXTENDS Naturals, FiniteSets
\* Three reads in order. The third reuses the first wire id after the first
\* is released. The underlying HTTP operation can finish after cancellation.
CONSTANTS ByNumber, KeepReading, ForgetCancel, DrainEarly
VARIABLES begun, live, done, told, cancelled, closed, drained, waiting
vars == <<begun,live,done,told,cancelled,closed,drained,waiting>>
Init == /\ begun = 0 /\ live = {} /\ done = {} /\ told = {} /\ cancelled = {}
        /\ closed = FALSE /\ drained = FALSE /\ waiting = 0
Start ==
    /\ ~closed /\ begun < 3 /\ (begun = 2 => 1 \notin live)
    /\ begun' = begun + 1 /\ live' = live \cup {begun'} /\ waiting' = waiting+1
    /\ UNCHANGED <<done,told,cancelled,closed,drained>>
Cancel(i) ==
    /\ i \in live /\ live' = live \ {i} /\ waiting' = waiting-1
    /\ cancelled' = IF ForgetCancel THEN cancelled ELSE cancelled \cup {i}
    /\ UNCHANGED <<begun,done,told,closed,drained>>
Answer(i) ==
    /\ i \in (1..begun) \ done /\ done' = done \cup {i}
    /\ LET active == i \in live \/ (ByNumber /\ i = 1 /\ 3 \in live)
       IN told' = IF active THEN told \cup {i} ELSE told
    /\ live' = live \ {i} /\ waiting' = Cardinality(live')
    /\ drained' = (closed /\ Cardinality(done') = begun)
    /\ UNCHANGED <<begun,cancelled,closed>>
Close ==
    /\ ~closed /\ closed' = TRUE /\ cancelled' = cancelled \cup live
    /\ live' = (IF KeepReading THEN live ELSE {}) /\ waiting' = Cardinality(live')
    /\ drained' = (DrainEarly \/ Cardinality(done) = begun)
    /\ UNCHANGED <<begun,done,told>>
End == /\ closed /\ drained /\ UNCHANGED vars
Finish == \E i \in 1..3 : Answer(i)
Next == Start \/ Close \/ End \/ Finish \/ \E i \in 1..3 : Cancel(i)
Spec == Init /\ [][Next]_vars /\ WF_vars(Finish)
Owned == live \cup cancelled \cup told = 1..begun
NoLate == cancelled \cap told = {}
Released == closed => waiting = 0
Counted == waiting = Cardinality(live) /\ waiting <= 2
Complete == drained => closed /\ Cardinality(done) = begun
Settles == closed ~> drained
=============================================================================
