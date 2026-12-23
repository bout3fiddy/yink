------------------------------- MODULE Thumbs -------------------------------
EXTENDS Naturals, FiniteSets
\* An answer ends with questions. A thumb is held on this device until the last
\* one, which sends them all. Words typed before that carry the thumbs held so
\* far. A send can be refused, or arrive with its receipt lost and be retried.
CONSTANTS Questions, HoldLast, DropHeld, FreshRetry, YesToRest
VARIABLES phase, held, sent, kind, id, board
vars == <<phase, held, sent, kind, id, board>>
Ids == 1..3
Init == /\ phase = "open" /\ held = {} /\ sent = {} /\ kind = "none"
        /\ id = 1 /\ board = {}
Fly(said, how) == /\ phase' = "flying" /\ sent' = said /\ kind' = how
Tap == /\ phase = "open" /\ \E q \in Questions \ held :
            IF held \union {q} = Questions
            THEN /\ Fly(Questions, "thumbs")
                 /\ held' = IF HoldLast THEN Questions ELSE held
            ELSE held' = held \union {q} /\ UNCHANGED <<phase, sent, kind>>
       /\ UNCHANGED <<id, board>>
Untap == /\ phase = "open" /\ \E q \in held : held' = held \ {q}
         /\ UNCHANGED <<phase, sent, kind, id, board>>
All == /\ phase = "open" /\ Fly(Questions, "thumbs") /\ UNCHANGED <<held, id, board>>
Type == /\ phase = "open"
        /\ Fly(IF DropHeld THEN {} ELSE IF YesToRest THEN Questions ELSE held, "words")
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
Next == Tap \/ Untap \/ All \/ Type \/ Heard \/ Unheard \/ Lose \/ Refuse \/ Retry \/ Observe \/ Done
\* A receipt can be lost any number of times, not for ever: a retry is heard in the end.
Spec == Init /\ [][Next]_vars /\ WF_vars(Retry) /\ SF_vars(Heard) /\ WF_vars(Observe)
\* A thumb still to be pressed is always there to press: none is left filled and unsent.
Pressable == phase = "open" => held # Questions
\* Words carry exactly the thumbs held: none is lost, and no question left alone is a yes.
Honest == \A one \in board : one.kind = "words" => one.said = held
Whole == \A one \in board : one.kind = "thumbs" => one.said = Questions
Once == Cardinality(board) <= 1
Settles == phase = "flying" ~> phase \in {"answered", "open"}
=============================================================================
