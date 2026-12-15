---------------------------- MODULE TurnReview ----------------------------
EXTENDS Naturals
\* Two turns on one board. Request 1 is carried by either 2 or 3. Either
\* answer can come first. The clock guesses 2 if both are available.
CONSTANTS GuessTime, ForgetGroup
VARIABLES answer, live, past, checked, peer, shown
vars == <<answer,live,past,checked,peer,shown>>
Ids == 1..3
Empty == [i \in Ids |-> 0]
Known == {i \in Ids : live[i] # 0 \/ past[i] # 0}
Init == /\ answer \in {2,3} /\ live = Empty /\ past = Empty
        /\ checked = {} /\ peer = 0 /\ shown = FALSE
Ack(i) ==
    /\ i \notin Known
    /\ live' = [live EXCEPT ![i] = IF i = answer THEN 1 ELSE i]
    /\ UNCHANGED <<answer,past,checked,peer,shown>>
Check(i) ==
    /\ i \in Known /\ i # 1
    /\ checked' = IF i \in checked THEN checked \ {i} ELSE checked \cup {i}
    /\ UNCHANGED <<answer,live,past,peer,shown>>
Rotate(i) ==
    /\ live[i] # 0 /\ live' = [live EXCEPT ![i] = 0]
    /\ past' = [past EXCEPT ![i] = IF ForgetGroup THEN 4 ELSE live[i]]
    /\ UNCHANGED <<answer,checked,peer,shown>>
Group(i) == IF live[i] # 0 THEN live[i] ELSE past[i]
Read ==
    /\ 1 \in Known
    /\ LET matches == {i \in Known \ {1} : Group(i) = Group(1) \/ GuessTime}
       IN peer' = IF 2 \in matches THEN 2 ELSE IF 3 \in matches THEN 3 ELSE 0
    /\ shown' = (peer' # 0 /\ peer' \notin checked)
    /\ UNCHANGED <<answer,live,past,checked>>
Next == Read \/ (\E i \in Ids : Ack(i) \/ Check(i) \/ Rotate(i))
Spec == Init /\ [][Next]_vars
FollowsAnswer ==
    [][Read => /\ peer' = (IF answer \in Known THEN answer ELSE 0)
               /\ shown' = (answer \in Known \ checked)]_vars
Scoped == checked \subseteq Known \ {1}
=============================================================================
