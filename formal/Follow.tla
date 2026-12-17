----------------------------- MODULE Follow -----------------------------
EXTENDS Naturals, FiniteSets
\* Two writers, one paused replica. A blank entry is a clear tombstone.
CONSTANTS Keys, Limit, Writes, ReuseSeq, CarryPage, LowerRead, DropNewest, StaleWrite, ForgetAll
VARIABLES version, drafts, seen, mark, board, page
vars == <<version, drafts, seen, mark, board, page>>
Blank == [seq |-> 0, text |-> FALSE]
Init == /\ version = 0 /\ drafts = [k \in Keys |-> Blank]
        /\ seen = [k \in Keys |-> 0] /\ mark = 0 /\ board = 1 /\ page = 0
Older(a,b) == IF a.text = b.text THEN a.seq < b.seq ELSE ~a.text
Live(d) == {k \in Keys : d[k].seq > 0}
Trim(d) ==
    IF Cardinality(Live(d)) <= Limit THEN d
    ELSE LET oldest == CHOOSE k \in Live(d) :
                          \A j \in Live(d) : ~Older(d[j],d[k])
         IN [d EXCEPT ![oldest] = Blank]
Type(k) ==
    /\ version < Writes /\ version' = version+1
    /\ LET seq == CASE ReuseSeq -> drafts[k].seq+1
                       [] StaleWrite /\ drafts[k].seq > 0 -> drafts[k].seq
                       [] OTHER -> version'
           item == [seq |-> seq, text |-> ~drafts[k].text]
       IN drafts' = IF DropNewest /\ Cardinality(Live(drafts)) = Limit /\ k \notin Live(drafts)
                    THEN drafts ELSE Trim([drafts EXCEPT ![k] = item])
    /\ UNCHANGED <<seen, mark, board, page>>
Sync == /\ seen' = [k \in Keys |-> IF drafts[k].seq > seen[k] THEN drafts[k].seq ELSE seen[k]]
        /\ UNCHANGED <<drafts, version, mark, board, page>>
Read == /\ \E m \in 1..2 : mark' = IF LowerRead \/ m > mark THEN m ELSE mark
        /\ UNCHANGED <<version, drafts, seen, board, page>>
Go == /\ board' \in 1..2
      /\ page' = IF board' = board THEN board ELSE IF CarryPage THEN page ELSE 0
      /\ UNCHANGED <<version, drafts, seen, mark>>
\* A restart whose saved place may be one since retired: only the place is forgotten.
Restart == /\ drafts' = IF ForgetAll THEN [k \in Keys |-> Blank] ELSE drafts
           /\ page' = 0
           /\ UNCHANGED <<version, seen, mark, board>>
Next == Sync \/ Read \/ Go \/ Restart \/ \E k \in Keys : Type(k)
Spec == Init /\ [][Next]_vars /\ WF_vars(Sync)
Scoped == page = 0 \/ page = board
Bounded == Cardinality(Live(drafts)) <= Limit
Monotone == [][mark' >= mark]_vars
Inserted == [][\A k \in Keys : Type(k) => drafts[k].text \/ drafts'[k].text]_vars
Visible == [][\A k \in Keys : (drafts'[k] # drafts[k] /\ drafts'[k].text)
                                  => drafts'[k].seq > seen[k]]_vars
Kept == [][version' = version => Live(drafts) \subseteq Live(drafts')]_vars
CaughtUp == <>([](\A k \in Live(drafts) : seen[k] = drafts[k].seq))
=============================================================================
