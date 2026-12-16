--------------------------- MODULE Sketches ---------------------------
EXTENDS Naturals
\* Two independent captions and one that uses both of their shapes.
CONSTANT ClearAll
VARIABLES live, review, painted, saved
vars == <<live, review, painted, saved>>
Ids == 1..3
Parts(i) == IF i = 3 THEN {1,2} ELSE {i}
Shared(i) == {j \in live : Parts(i) \cap Parts(j) # {}}
Init == /\ live = {} /\ review = {} /\ painted = {} /\ saved = {}
Start(i) == /\ i \notin live /\ Shared(i) \cap review = {}
            /\ live' = (live \ Shared(i)) \cup {i}
            /\ painted' = painted \ Shared(i)
            /\ UNCHANGED <<review, saved>>
Pose(i) == /\ i \in live \ review /\ painted' = painted \cup {i}
           /\ UNCHANGED <<live, review, saved>>
Propose(i) == /\ i \in live \ review /\ review' = review \cup {i}
              /\ painted' = painted \cup {i} /\ UNCHANGED <<live, saved>>
Discard(i) == /\ i \in review /\ review' = review \ {i}
              /\ painted' = painted \ {i} /\ UNCHANGED <<live, saved>>
Remove(group) == /\ live' = live \ group /\ review' = review \ group
                 /\ painted' = IF ClearAll THEN {} ELSE painted \ group
Stop(i) == /\ i \in live /\ Remove({i}) /\ UNCHANGED saved
Apply(i) == /\ i \in review /\ Remove({i}) /\ saved' = saved \cup {i}
Paper == /\ Remove(live \ review) /\ UNCHANGED saved
Leave == /\ Remove(live) /\ UNCHANGED saved
Next == Paper \/ Leave \/ (\E i \in Ids : Start(i) \/ Pose(i) \/ Propose(i)
                                      \/ Discard(i) \/ Stop(i) \/ Apply(i))
Spec == Init /\ [][Next]_vars
Exclusive == \A i \in live : Shared(i) = {i}
Owned == review \subseteq painted /\ painted \subseteq live
Independent == [][\A i \in painted \cap live' : i \in painted' \/ Discard(i)]_vars
Confirmed == [][saved' \ saved \subseteq review]_vars
========================================================================
