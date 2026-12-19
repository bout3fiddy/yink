----------------------------- MODULE Marks -----------------------------
EXTENDS Naturals, FiniteSets
\* Two tabs on one board share one bounded localStorage key for resolved
\* comment numbers. Answer 1 stays in the request lane while standalone
\* messages 2..4 rotate through a 1-slot message lane and may retire.
CONSTANTS ClobberTab, DropOlder, EvictLive, Unbounded
VARIABLES msg, next_msg, view, resolved, store
vars == <<msg, next_msg, view, resolved, store>>

Seqs == 1..4
Notes == 1..2
Tabs == 1..2
\* One item plus one message can be live at once; keep head + OlderCap entries.
OlderCap == 2
Empty == [s \in Seqs |-> {}]

ServerLive == IF msg = 0 THEN {1} ELSE {1, msg}
MaxOf(S) == CHOOSE x \in S : \A y \in S : x >= y
AllowedNotes(s) == IF s = 1 THEN Notes ELSE {1}

Init ==
    /\ msg = 0
    /\ next_msg = 2
    /\ view = [t \in Tabs |-> {1}]
    /\ resolved = Empty
    /\ store = Empty

Arrive ==
    /\ next_msg <= 4
    /\ msg' = next_msg
    /\ next_msg' = next_msg + 1
    /\ UNCHANGED <<view, resolved, store>>

Retire ==
    /\ msg # 0
    /\ msg' = 0
    /\ UNCHANGED <<next_msg, view, resolved, store>>

Poll(t) ==
    /\ view[t] # ServerLive
    /\ view' = [view EXCEPT ![t] = ServerLive]
    /\ UNCHANGED <<msg, next_msg, resolved, store>>

Pack(merged, pinning, kept_seq, max_seen) ==
    LET dom == {s \in Seqs : merged[s] # {}}
        live_dom == {s \in dom : s > max_seen \/ s = kept_seq \/ s \in pinning}
        active == IF Unbounded \/ EvictLive THEN dom ELSE live_dom
        highest == MaxOf(active)
        rest == active \ {highest}
        kept_rest ==
            IF Unbounded THEN rest
            ELSE IF EvictLive THEN
                {s \in rest : Cardinality({u \in rest : u > s}) < OlderCap}
            ELSE IF Cardinality(rest) <= OlderCap THEN rest
            ELSE {s \in rest :
                    Cardinality({u \in rest :
                      (u > max_seen /\ s <= max_seen) \/
                      ((u > max_seen) = (s > max_seen) /\ u > s)}) < OlderCap}
        saved == {highest} \cup kept_rest
    IN [s \in Seqs |-> IF s \in saved THEN merged[s] ELSE {}]

Resolve(t, n) ==
    LET seq == MaxOf(view[t])
        max_seen == MaxOf(view[t])
        dom == {s \in Seqs : store[s] # {}}
        merged == [s \in Seqs |-> IF s = seq THEN store[s] \cup {n} ELSE store[s]]
    IN /\ n \in AllowedNotes(seq)
       /\ n \notin resolved[seq]
       /\ resolved' = [resolved EXCEPT ![seq] = @ \cup {n}]
       /\ store' =
            IF ClobberTab THEN
                [s \in Seqs |-> IF s = seq THEN {n} ELSE {}]
            ELSE IF DropOlder /\ dom # {} /\ seq < MaxOf(dom) THEN
                store
            ELSE
                Pack(merged, view[t], seq, max_seen)
       /\ UNCHANGED <<msg, next_msg, view>>

Idle == UNCHANGED vars

Next ==
    \/ Arrive
    \/ Retire
    \/ \E t \in Tabs : Poll(t)
    \/ \E t \in Tabs, n \in Notes : Resolve(t, n)
    \/ Idle

Spec == Init /\ [][Next]_vars

Retained == \A s \in ServerLive : resolved[s] \subseteq store[s]
Bounded == Cardinality({s \in Seqs : store[s] # {}}) <= 1 + OlderCap
=============================================================================
