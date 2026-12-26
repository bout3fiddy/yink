----------------------------- MODULE DrawnReply -----------------------------
EXTENDS Naturals, FiniteSets
\* A visual in an answer holds what the person sets on this device. A press sends the words
\* the visual shows it would send, once. Words typed in the chat answer in its place and take
\* nothing from the visual along. A send can be refused, or its receipt lost and be retried.
\* 0 is nothing set yet: a visual that needs a choice cannot be sent without one.
CONSTANTS Values, SendBlank, SendLater, FreshRetry, KeepOpen, TypedTakes
VARIABLES phase, set, shown, sent, kind, id, board
vars == <<phase, set, shown, sent, kind, id, board>>
Init == /\ phase = "open" /\ set = 0 /\ shown = 0 /\ sent = 0 /\ kind = "none"
        /\ id = 1 /\ board = {}
\* Set and shown change together: the words over Send always say what is set.
Set == /\ phase = "open" /\ \E v \in Values : set' = v /\ shown' = v
       /\ UNCHANGED <<phase, sent, kind, id, board>>
\* SendLater reads the visual as the request leaves, after it may have changed again.
Press == /\ phase = "open" /\ (SendBlank \/ set # 0)
         /\ phase' = "flying" /\ kind' = "drawn" /\ shown' = set
         /\ sent' \in IF SendLater THEN Values ELSE {set}
         /\ UNCHANGED <<set, id, board>>
Type == /\ phase = "open" /\ phase' = "flying" /\ kind' = "words"
        /\ sent' = IF TypedTakes THEN set ELSE 0
        /\ UNCHANGED <<set, shown, id, board>>
Take == board' = board \union {[id |-> id, said |-> sent, kind |-> kind]}
Arrive(next) == /\ phase = "flying" /\ Take
                /\ phase' = IF KeepOpen /\ next = "answered" THEN "open" ELSE next
                /\ id' = IF KeepOpen /\ id < 3 THEN id + 1 ELSE id
                /\ UNCHANGED <<set, shown, sent, kind>>
Heard == Arrive("answered")
Unheard == Arrive("unsure")
Lose == /\ phase = "flying" /\ phase' = "unsure"
        /\ UNCHANGED <<set, shown, sent, kind, id, board>>
Refuse == /\ phase = "flying" /\ board = {} /\ id < 3 /\ phase' = "open" /\ id' = id + 1
          /\ UNCHANGED <<set, shown, sent, kind, board>>
Retry == /\ phase = "unsure" /\ phase' = "flying"
         /\ id' = IF FreshRetry /\ id < 3 THEN id + 1 ELSE id
         /\ UNCHANGED <<set, shown, sent, kind, board>>
\* The chat shows a message the board turned out to hold.
Observe == /\ phase = "unsure" /\ board # {} /\ phase' = "answered"
           /\ UNCHANGED <<set, shown, sent, kind, id, board>>
Done == phase = "answered" /\ UNCHANGED vars
Next == \/ Set \/ Press \/ Type \/ Heard \/ Unheard \/ Lose \/ Refuse \/ Retry \/ Observe
        \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Retry) /\ SF_vars(Heard) /\ WF_vars(Observe)
\* What reaches the board is what the visual said it would send, and never a blank.
Honest == \A one \in board : one.kind = "drawn" => one.said = shown /\ one.said # 0
Apart == \A one \in board : one.kind = "words" => one.said = 0
Once == Cardinality(board) <= 1
Settles == phase = "flying" ~> phase \in {"answered", "open"}
=============================================================================
