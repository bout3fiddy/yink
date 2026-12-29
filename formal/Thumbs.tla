------------------------------- MODULE Thumbs -------------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Questions, SendAll, DropHeld, FreshRetry, YesToRest
VARIABLES phase, held, sent, kind, id, board
vars == <<phase, held, sent, kind, id, board>>
Ids == 1..3
Init == /\ phase = "open" /\ held = {} /\ sent = {} /\ kind = "none"
        /\ id = 1 /\ board = {}
Fly(said, how) == /\ phase' = "flying" /\ sent' = said /\ kind' = how
Yes(qs) == {[q |-> q, yes |-> TRUE] : q \in qs}
Asked(answers) == {a.q : a \in answers}
Tap == /\ phase = "open" /\ \E q \in Questions, y \in BOOLEAN :
            held' = {a \in held : a.q # q} \union {[q |-> q, yes |-> y]}
       /\ UNCHANGED <<phase, sent, kind, id, board>>
Untap == /\ phase = "open" /\ \E a \in held : held' = held \ {a}
         /\ UNCHANGED <<phase, sent, kind, id, board>>
Send == /\ phase = "open" /\ held # {}
        /\ Fly(IF SendAll THEN held \union Yes(Questions \ Asked(held)) ELSE held, "thumbs")
        /\ UNCHANGED <<held, id, board>>
All == /\ phase = "open" /\ Fly(Yes(Questions), "all") /\ UNCHANGED <<held, id, board>>
Type == /\ phase = "open"
        /\ Fly(IF DropHeld THEN {}
               ELSE IF YesToRest THEN held \union Yes(Questions \ Asked(held)) ELSE held, "words")
        /\ UNCHANGED <<held, id, board>>
Take == board' = board \union {[id |-> id, said |-> sent, kind |-> kind]}
Arrive(next) == /\ phase = "flying" /\ Take /\ phase' = next
                /\ UNCHANGED <<held, sent, kind, id>>
Heard == Arrive("answered")
Unheard == Arrive("unsure")
Lose == /\ phase = "flying" /\ phase' = "unsure" /\ UNCHANGED <<held, sent, kind, id, board>>
Refuse == /\ phase = "flying" /\ board = {} /\ phase' = "open" /\ id < 3 /\ id' = id + 1
          /\ UNCHANGED <<held, sent, kind, board>>
Retry == /\ phase = "unsure" /\ phase' = "flying"
         /\ id' = IF FreshRetry /\ id < 3 THEN id + 1 ELSE id
         /\ UNCHANGED <<held, sent, kind, board>>
Observe == /\ phase = "unsure" /\ board # {} /\ phase' = "answered"
           /\ UNCHANGED <<held, sent, kind, id, board>>
Done == phase = "answered" /\ UNCHANGED vars
Next == Tap \/ Untap \/ Send \/ All \/ Type \/ Heard \/ Unheard \/ Lose \/ Refuse \/ Retry \/ Observe \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Retry) /\ SF_vars(Heard) /\ WF_vars(Observe)
Honest == \A one \in board : one.kind \in {"thumbs", "words"} => one.said = held
Single == \A a, b \in held : a.q = b.q => a = b
Whole == \A one \in board : one.kind = "all" => one.said = Yes(Questions)
Once == Cardinality(board) <= 1
Settles == phase = "flying" ~> phase \in {"answered", "open"}
=============================================================================
