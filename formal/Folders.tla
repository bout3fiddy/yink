--------------------------- MODULE Folders ---------------------------
EXTENDS Naturals
CONSTANT Inherit
Boards == {"a", "b"}
Paths == {"docs", "photos", "app"}
Legacy(b) == IF b = "a" THEN {"app"} ELSE {}
VARIABLES kept, cwd, used
vars == <<kept, cwd, used>>

Init == /\ kept = [b \in Boards |-> Legacy(b)]
        /\ used = [b \in Boards |-> {}]
        /\ cwd = [b \in Boards |-> "closed"]

Start(b) ==
    /\ cwd[b] = "closed"
    /\ cwd' = [cwd EXCEPT ![b] = IF Inherit THEN "app" ELSE b]
    /\ UNCHANGED <<kept, used>>

Remember(b, p) ==
    /\ cwd[b] = b
    /\ used' = [used EXCEPT ![b] = @ \cup {p}]
    /\ kept' = [kept EXCEPT ![b] = @ \cup {p}]
    /\ UNCHANGED cwd

Stop(b) ==
    /\ cwd' = [cwd EXCEPT ![b] = "closed"]
    /\ UNCHANGED <<kept, used>>

Next == \E b \in Boards : Start(b) \/ Stop(b) \/ (\E p \in Paths : Remember(b, p))
Spec == Init /\ [][Next]_vars
BoardStart == \A b \in Boards : cwd[b] \in {"closed", b}
OwnHints == \A b \in Boards : kept[b] = Legacy(b) \cup used[b]
=====================================================================
