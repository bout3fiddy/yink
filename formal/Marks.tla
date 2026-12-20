----------------------------- MODULE Marks -----------------------------
EXTENDS Naturals, FiniteSets
\* Two tabs on one board share one bounded localStorage key for resolved
\* comment numbers. Answer 1 stays in the request lane while standalone
\* messages 2..5 rotate through a 2-slot message lane and may retire.
CONSTANTS ClobberTab, DropOlder, EvictLive, Unbounded, NoFreshLive, StaleWins
VARIABLES msgs, next_msg, view, mem, resolved, store, seen, live
vars == <<msgs, next_msg, view, mem, resolved, store, seen, live>>

Seqs == 1..5
Notes == 1..2
Tabs == 1..2
\* One item plus two messages can be live at once; keep head + OlderCap entries.
OlderCap == 3
Empty == [s \in Seqs |-> {}]

ServerLive == {1} \cup msgs
MaxOf(S) == CHOOSE x \in S : \A y \in S : x >= y
MinOf(S) == CHOOSE x \in S : \A y \in S : x <= y
AllowedNotes(s) == IF s = 1 THEN Notes ELSE {1}
Dom(m) == {s \in Seqs : m[s] # {}}

Init ==
    /\ msgs = {}
    /\ next_msg = 2
    /\ view = [t \in Tabs |-> {1}]
    /\ mem = [t \in Tabs |-> {}]
    /\ resolved = Empty
    /\ store = Empty
    /\ seen = 0
    /\ live = {}

Arrive ==
    /\ next_msg <= 5
    /\ msgs' = (IF Cardinality(msgs) = 2 THEN msgs \ {MinOf(msgs)} ELSE msgs) \cup {next_msg}
    /\ next_msg' = next_msg + 1
    /\ UNCHANGED <<view, mem, resolved, store, seen, live>>

Retire ==
    /\ msgs # {}
    /\ msgs' = {}
    /\ UNCHANGED <<next_msg, view, mem, resolved, store, seen, live>>

Poll(t) ==
    /\ view[t] # ServerLive
    /\ view' = [view EXCEPT ![t] = ServerLive]
    /\ UNCHANGED <<msgs, next_msg, mem, resolved, store, seen, live>>

NextSeen(max_seen) == IF max_seen > seen THEN max_seen ELSE seen
NextLive(pinning, max_seen) ==
    IF max_seen > seen THEN pinning
    ELSE IF max_seen = seen THEN pinning \cap live
    ELSE live

Priority(s, kept_seq, pinning, max_seen, n_live, n_seen) ==
    IF StaleWins THEN
        IF s = kept_seq \/ s \in pinning THEN 0
        ELSE IF s > max_seen THEN 1
        ELSE 2
    ELSE IF NoFreshLive THEN
        IF s > max_seen THEN 0
        ELSE IF s = kept_seq THEN 1
        ELSE IF s \in pinning THEN 2
        ELSE 3
    ELSE
        IF s = kept_seq THEN 0
        ELSE IF s > n_seen THEN 1
        ELSE IF s \in n_live THEN 2
        ELSE 3

Pack(merged, pinning, kept_seq, max_seen, n_live, n_seen) ==
    LET dom == Dom(merged)
        fresh_dom ==
            IF NoFreshLive \/ StaleWins THEN
                {s \in dom : s > max_seen \/ s = kept_seq \/ s \in pinning}
            ELSE
                {s \in dom : s = kept_seq \/ s > n_seen \/ s \in n_live}
        active == IF Unbounded \/ EvictLive THEN dom ELSE fresh_dom
        highest == MaxOf(active)
        rest == active \ {highest}
        kept_rest ==
            IF Unbounded THEN rest
            ELSE IF EvictLive THEN
                {s \in rest : Cardinality({u \in rest : u > s}) < OlderCap}
            ELSE IF Cardinality(rest) <= OlderCap THEN rest
            ELSE {s \in rest :
                    Cardinality({u \in rest :
                      LET pu == Priority(u, kept_seq, pinning, max_seen, n_live, n_seen)
                          ps == Priority(s, kept_seq, pinning, max_seen, n_live, n_seen)
                      IN pu < ps \/ (pu = ps /\ u > s)}) < OlderCap}
        saved == {highest} \cup kept_rest
    IN [s \in Seqs |-> IF s \in saved THEN merged[s] ELSE {}]

Resolve(t, n) ==
    LET seq == MaxOf(view[t])
        max_seen == MaxOf(view[t])
        n_seen == IF NoFreshLive \/ StaleWins THEN 0 ELSE NextSeen(max_seen)
        n_live == IF NoFreshLive \/ StaleWins THEN {} ELSE NextLive(view[t], max_seen)
        dom == Dom(store)
        base == [s \in Seqs |->
                    IF s \in mem[t] THEN store[s] \cup resolved[s] ELSE store[s]]
        merged == [s \in Seqs |-> IF s = seq THEN base[s] \cup {n} ELSE base[s]]
        packed ==
            IF ClobberTab THEN
                [s \in Seqs |-> IF s = seq THEN {n} ELSE {}]
            ELSE IF DropOlder /\ dom # {} /\ seq < MaxOf(dom) THEN
                store
            ELSE
                Pack(merged, view[t], seq, max_seen, n_live, n_seen)
    IN /\ n \in AllowedNotes(seq)
       /\ n \notin resolved[seq]
       /\ resolved' = [resolved EXCEPT ![seq] = @ \cup {n}]
       /\ store' = packed
       /\ mem' = [mem EXCEPT ![t] = Dom(packed)]
       /\ seen' = n_seen
       /\ live' = n_live
       /\ UNCHANGED <<msgs, next_msg, view>>

Idle == UNCHANGED vars

Next ==
    \/ Arrive
    \/ Retire
    \/ \E t \in Tabs : Poll(t)
    \/ \E t \in Tabs, n \in Notes : Resolve(t, n)
    \/ Idle

Spec == Init /\ [][Next]_vars

Retained == \A s \in ServerLive : resolved[s] \subseteq store[s]
Bounded == Cardinality(Dom(store)) <= 1 + OlderCap
=============================================================================
