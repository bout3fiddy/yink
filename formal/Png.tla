------------------------------ MODULE Png ------------------------------
EXTENDS Naturals
CONSTANTS Limit, LateFlush, LoseSpill
VARIABLES source, target, read, written, held, first, second
vars == <<source, target, read, written, held, first, second>>

\* One input pixel has target units. One output pixel takes source units.
\* A row of partial sums is committed only after its last contribution.
Init == /\ source \in 1..Limit
        /\ target \in 1..source
        /\ read = 0 /\ written = 0 /\ held = 0 /\ first = 0 /\ second = 0

Step ==
    LET need == source - held
        take == IF target >= need THEN need ELSE target
        fills == IF LateFlush THEN target > need ELSE target >= need
    IN /\ read < source
       /\ read' = read + 1
       /\ first' = take
       /\ second' = IF LoseSpill THEN 0 ELSE target - take
       /\ written' = IF fills THEN written + 1 ELSE written
       /\ held' = IF fills THEN second' ELSE held + take
       /\ UNCHANGED <<source, target>>

Done == /\ read = source
        /\ UNCHANGED vars
Next == Step \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Step)
Coverage ==
    /\ read \in 0..source /\ written \in 0..target
    /\ held \in 0..(source-1)
    /\ read * target = written * source + held
    /\ read > 0 => first > 0 /\ first + second = target
    /\ second > 0 => written < target /\ held = second
    /\ read = source => written = target /\ held = 0
Complete == <>(read = source /\ written = target)
=============================================================================
