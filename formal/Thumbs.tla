------------------------------- MODULE Thumbs -------------------------------
EXTENDS Naturals, FiniteSets
\* An answer ends with questions. A thumb up or down is held on this device until
\* Send, which sends those held, or Yes to all. Words typed before that carry
\* them too. A send can be refused, or arrive with its receipt lost and be retried.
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
\* The chat shows a message the board turned out to hold.
Observe == /\ phase = "unsure" /\ board # {} /\ phase' = "answered"
           /\ UNCHANGED <<held, sent, kind, id, board>>
Done == phase = "answered" /\ UNCHANGED vars
Next == Tap \/ Untap \/ Send \/ All \/ Type \/ Heard \/ Unheard \/ Lose \/ Refuse \/ Retry \/ Observe \/ Done
\* A receipt can be lost any number of times, not for ever: a retry is heard in the end.
Spec == Init /\ [][Next]_vars /\ WF_vars(Retry) /\ SF_vars(Heard) /\ WF_vars(Observe)
\* Send and words carry exactly the thumbs held: none is lost, no question left alone is a
\* yes, and no question is told both.
Honest == \A one \in board : one.kind \in {"thumbs", "words"} => one.said = held
Single == \A a, b \in held : a.q = b.q => a = b
Whole == \A one \in board : one.kind = "all" => one.said = Yes(Questions)
Once == Cardinality(board) <= 1
Settles == phase = "flying" ~> phase \in {"answered", "open"}
=============================================================================
