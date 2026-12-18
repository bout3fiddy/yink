------------------------------- MODULE Turns -------------------------------
EXTENDS Naturals, FiniteSets
\* Two messages from the person. A distinct sender, an agent asking or a guest
\* the person let in, must wait: it never steers the person's turn. A steering
\* message sent before a result can be echoed after it in a different turn.
\* An answer the board did not hear has the message sent again: it is not run again.
CONSTANTS JoinOnSend, StopWaiting, ForgetStop, ForgetAnswered, GuestSteers
VARIABLES phase, group, stopped, interrupt, count, result, unrelated
vars == <<phase, group, stopped, interrupt, count, result, unrelated>>
Ids == {1,2}
At(p) == {i \in Ids : phase[i] = p}
InHand == At("running")
Head == IF 1 \in InHand THEN group[1] ELSE IF 2 \in InHand THEN group[2] ELSE 0
Init == /\ phase = [i \in Ids |-> "held"] /\ group = [i \in Ids |-> 0]
        /\ stopped = {} /\ interrupt = FALSE /\ count = 0 /\ result = {}
        /\ unrelated = "held"
Send(i) ==
    /\ phase[i] = "held" /\ unrelated # "running"
    /\ phase' = [phase EXCEPT ![i] = "sent"]
    /\ group' = [group EXCEPT ![i] = IF JoinOnSend THEN Head ELSE 0]
    /\ UNCHANGED <<stopped,interrupt,count,result,unrelated>>
Echo(i) ==
    /\ phase[i] = "sent" /\ phase' = [phase EXCEPT ![i] = "running"]
    /\ group' = [group EXCEPT ![i] = IF Head = 0 THEN i ELSE Head]
    /\ interrupt' = (interrupt \/ (i \in stopped /\ ~ForgetStop))
    /\ UNCHANGED <<stopped,count,result,unrelated>>
Stop(i) ==
    /\ phase[i] # "done" /\ i \notin stopped /\ stopped' = stopped \cup {i}
    /\ phase' = [phase EXCEPT ![i] = IF @ = "held" THEN "done" ELSE @]
    /\ interrupt' = (interrupt \/ i \in InHand \/ (StopWaiting /\ phase[i] = "sent"))
    /\ UNCHANGED <<group,count,result,unrelated>>
Finish ==
    /\ InHand # {} /\ phase' = [i \in Ids |-> IF i \in InHand THEN "done" ELSE phase[i]]
    /\ interrupt' = FALSE /\ count' = count + (IF interrupt THEN 0 ELSE 1)
    /\ result' = IF interrupt THEN result ELSE result \cup {Head}
    /\ UNCHANGED <<group,stopped,unrelated>>
Resend(i) == /\ ForgetAnswered /\ phase[i] = "done" /\ i \in result /\ unrelated # "running"
             /\ phase' = [phase EXCEPT ![i] = "sent"] /\ group' = [group EXCEPT ![i] = 0]
             /\ UNCHANGED <<stopped,interrupt,count,result,unrelated>>
\* Another sender's message waits for the person's turn to end.
Other == /\ unrelated = "held" /\ (GuestSteers \/ (InHand = {} /\ At("sent") = {}))
         /\ unrelated' = "running"
         /\ UNCHANGED <<phase,group,stopped,interrupt,count,result>>
Release == /\ unrelated = "running" /\ unrelated' = "done"
           /\ UNCHANGED <<phase,group,stopped,interrupt,count,result>>
Ack == \E i \in Ids: Echo(i)
Next == Finish \/ Other \/ Release \/ Ack \/ (\E i \in Ids: Send(i) \/ Stop(i) \/ Resend(i))
        \/ (At("done") = Ids /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Ack) /\ WF_vars(Finish)
EchoOnly == /\ \A i \in At("sent") : group[i] = 0
            /\ \A i \in InHand : group[i] = Head /\ Head # 0
Targets == interrupt = (InHand \cap stopped # {})
Isolated == unrelated = "running" => InHand = {} /\ At("sent") = {}
OneAnswer == count = Cardinality(result) /\ result \cap stopped = {}
Settled == \A i \in Ids : (phase[i] = "sent") ~> (phase[i] = "done")
=============================================================================
