------------------------------ MODULE Gifs ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Words, StaleShows, LateHolds, TwoTaken
VARIABLES open, typed, out, shown, taking, held, away
vars == <<open,typed,out,shown,taking,held,away>>
Init == /\ open = FALSE /\ typed = 0 /\ out = {} /\ shown = 0
        /\ taking = 0 /\ held = 0 /\ away = FALSE
Open == /\ ~open /\ ~away /\ open' = TRUE
        /\ UNCHANGED <<typed,out,shown,taking,held,away>>
Type == /\ open /\ typed < Words /\ typed' = typed + 1
        /\ out' = (IF StaleShows THEN out ELSE {}) \cup {typed + 1}
        /\ UNCHANGED <<open,shown,taking,held,away>>
Answer(w) == /\ w \in out /\ out' = out \ {w} /\ shown' = IF open THEN w ELSE shown
             /\ UNCHANGED <<open,typed,taking,held,away>>
Fail(w) == /\ w \in out /\ out' = out \ {w}
           /\ UNCHANGED <<open,typed,shown,taking,held,away>>
Take == /\ open /\ shown > 0 /\ (TwoTaken \/ taking = 0) /\ taking < 2
        /\ taking' = taking + 1
        /\ UNCHANGED <<open,typed,out,shown,held,away>>
Hold == /\ taking > 0 /\ held < 2 /\ held' = held + 1 /\ taking' = taking - 1
        /\ open' = FALSE /\ away' = TRUE /\ out' = {}
        /\ UNCHANGED <<typed,shown>>
Lose == /\ taking > 0 /\ taking' = taking - 1
        /\ UNCHANGED <<open,typed,out,shown,held,away>>
Close == /\ open /\ open' = FALSE /\ away' = TRUE /\ out' = {}
         /\ taking' = IF LateHolds THEN taking ELSE 0
         /\ UNCHANGED <<typed,shown,held>>
Next == Open \/ Type \/ (\E w \in out: Answer(w) \/ Fail(w)) \/ Take \/ Hold \/ Lose \/ Close
Spec == Init /\ [][Next]_vars /\ WF_vars(\E w \in out: Answer(w) \/ Fail(w))
Forward == [][shown' >= shown]_vars
Asked == [][held' > held => open]_vars
Once == held <= 1
Settles == (out # {}) ~> (out = {})
=============================================================================
