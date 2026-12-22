------------------------ MODULE Outages ------------------------
EXTENDS Naturals, FiniteSets
\* Five failure ids, two slots. A second page can fail while a batch awaits its receipt.
CONSTANT ClearNewFailures
VARIABLES pending, flight, next, expired, online
vars == <<pending,flight,next,expired,online>>
Init == /\ pending = {} /\ flight = {} /\ next = 1 /\ expired = 0 /\ online = FALSE
Newest(s) == {n \in s: Cardinality({m \in s:m > n}) < 2}
Fail == /\ next <= 5 /\ next' = next+1 /\ pending' = Newest(pending \cup {next})
        /\ online' = FALSE /\ UNCHANGED <<expired,flight>>
Reopen == /\ flight' = {} /\ online' = FALSE /\ UNCHANGED <<pending,next,expired>>
Recover == /\ online' = TRUE /\ flight' = pending /\ UNCHANGED <<pending,next,expired>>
Ack == /\ flight # {} /\ flight' = {}
       /\ pending' = IF ClearNewFailures THEN {} ELSE pending \ flight
       /\ UNCHANGED <<online,next,expired>>
Age == /\ expired+1 < next /\ expired' = expired+1 /\ pending' = pending \ {expired+1}
       /\ UNCHANGED <<online,flight,next>>
Spec == Init /\ [][Fail \/ Reopen \/ Recover \/ Ack \/ Age]_vars
Bounded == /\ Cardinality(pending) <= 2 /\ pending \subseteq (expired+1)..(next-1)
           /\ Cardinality(flight) <= 2
Safe == [][(pending \ pending') \subseteq (flight \cup (1..expired') \cup
          (IF next' > next THEN pending \ Newest(pending \cup {next}) ELSE {}))]_vars
=================================================================
