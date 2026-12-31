------------------------------- MODULE Turns -------------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS JoinOnSend, StopWaiting, ForgetStop, ForgetAnswered, GuestSteers,
          CutStep, WaitForWork, DropPaused, WaitForStep, DropAsked
VARIABLES phase, group, stopped, interrupt, count, result, unrelated, step, pausing
person == <<phase, group, stopped, interrupt, count, result>>
vars == <<phase, group, stopped, interrupt, count, result, unrelated, step, pausing>>
Ids == {1,2}
At(p) == {i \in Ids : phase[i] = p}
InHand == At("running")
Head == IF 1 \in InHand THEN group[1] ELSE IF 2 \in InHand THEN group[2] ELSE 0
Theirs == unrelated \in {"sent", "running"}
Init == /\ phase = [i \in Ids |-> "held"] /\ group = [i \in Ids |-> 0]
        /\ stopped = {} /\ interrupt = FALSE /\ count = 0 /\ result = {}
        /\ unrelated = "held" /\ step = FALSE /\ pausing = FALSE
Send(i) ==
    /\ phase[i] = "held" /\ (GuestSteers \/ ~Theirs)
    /\ phase' = [phase EXCEPT ![i] = "sent"]
    /\ group' = [group EXCEPT ![i] = IF JoinOnSend THEN Head ELSE 0]
    /\ UNCHANGED <<stopped,interrupt,count,result,unrelated,step,pausing>>
Wait(i) ==
    /\ phase[i] = "held" /\ Theirs /\ ~GuestSteers
    /\ phase' = [phase EXCEPT ![i] = "waiting"]
    /\ pausing' = (pausing \/ (unrelated = "running" /\ (CutStep \/ ~step) /\ ~WaitForWork))
    /\ UNCHANGED <<group,stopped,interrupt,count,result,unrelated,step>>
Echo(i) ==
    /\ phase[i] = "sent" /\ phase' = [phase EXCEPT ![i] = "running"]
    /\ group' = [group EXCEPT ![i] = IF Head = 0 THEN i ELSE Head]
    /\ interrupt' = (interrupt \/ (i \in stopped /\ ~ForgetStop))
    /\ UNCHANGED <<stopped,count,result,unrelated,step,pausing>>
Stop(i) ==
    /\ phase[i] # "done" /\ i \notin stopped /\ stopped' = stopped \cup {i}
    /\ phase' = [phase EXCEPT ![i] = IF @ \in {"held","waiting"} THEN "done" ELSE @]
    /\ interrupt' = (interrupt \/ i \in InHand \/ (StopWaiting /\ phase[i] = "sent"))
    /\ UNCHANGED <<group,count,result,unrelated,step,pausing>>
Asked(i) == interrupt /\ i \in InHand /\ i # Head /\ i \notin stopped /\ ~DropAsked
Finish ==
    /\ InHand # {}
    /\ phase' = [i \in Ids |-> IF Asked(i) THEN "sent" ELSE IF i \in InHand THEN "done" ELSE phase[i]]
    /\ group' = [i \in Ids |-> IF Asked(i) THEN 0 ELSE group[i]]
    /\ interrupt' = FALSE /\ count' = count + (IF interrupt THEN 0 ELSE 1)
    /\ result' = IF interrupt THEN result ELSE result \cup {Head}
    /\ unrelated' = IF unrelated = "paused" /\ At("sent") = {} /\ ~(\E i \in Ids : Asked(i))
                     THEN "sent" ELSE unrelated
    /\ UNCHANGED <<stopped,step,pausing>>
Resend(i) == /\ ForgetAnswered /\ phase[i] = "done" /\ i \in result /\ ~Theirs
             /\ phase' = [phase EXCEPT ![i] = "sent"] /\ group' = [group EXCEPT ![i] = 0]
             /\ UNCHANGED <<stopped,interrupt,count,result,unrelated,step,pausing>>
Other == /\ unrelated = "held" /\ (GuestSteers \/ (InHand = {} /\ At("sent") = {}))
         /\ unrelated' = "sent"
         /\ UNCHANGED <<person,step,pausing>>
OtherEcho == /\ unrelated = "sent" /\ unrelated' = "running"
             /\ pausing' = (At("waiting") # {} /\ ~WaitForWork)
             /\ UNCHANGED <<person,step>>
StepBegin == /\ unrelated = "running" /\ ~step /\ ~pausing /\ step' = TRUE
             /\ UNCHANGED <<person,unrelated,pausing>>
StepEnd == /\ step /\ step' = FALSE
           /\ pausing' = (pausing \/ (At("waiting") # {} /\ ~WaitForWork))
           /\ UNCHANGED <<person,unrelated>>
Late == /\ unrelated = "running" /\ step /\ At("waiting") # {} /\ ~WaitForStep
        /\ step' = FALSE /\ pausing' = TRUE /\ UNCHANGED <<person,unrelated>>
Handed == phase' = [i \in Ids |-> IF phase[i] = "waiting" THEN "sent" ELSE phase[i]]
Paused == /\ pausing /\ pausing' = FALSE /\ step' = FALSE /\ Handed
          /\ unrelated' = IF DropPaused THEN "done"
                          ELSE IF At("waiting") = {} THEN "sent" ELSE "paused"
          /\ UNCHANGED <<group,stopped,interrupt,count,result>>
Release == /\ unrelated = "running" /\ ~step /\ unrelated' = "done"
           /\ pausing' = FALSE /\ Handed
           /\ UNCHANGED <<group,stopped,interrupt,count,result,step>>
Ack == \E i \in Ids: Echo(i)
Next == Finish \/ Other \/ OtherEcho \/ StepBegin \/ StepEnd \/ Late \/ Paused \/ Release \/ Ack
        \/ (\E i \in Ids: Send(i) \/ Wait(i) \/ Stop(i) \/ Resend(i))
        \/ (At("done") = Ids /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Ack) /\ WF_vars(Finish)
        /\ WF_vars(OtherEcho) /\ WF_vars(Late) /\ WF_vars(Paused)
EchoOnly == /\ \A i \in At("sent") : group[i] = 0
            /\ \A i \in InHand : group[i] = Head /\ Head # 0
Targets == interrupt = (InHand \cap stopped # {})
Isolated == Theirs => InHand = {} /\ At("sent") = {}
OneAnswer == count = Cardinality(result) /\ result \cap stopped = {}
Unbroken == pausing => ~step
Settled == \A i \in Ids : (phase[i] = "sent") ~> (phase[i] = "done")
Prompt == (unrelated = "running" /\ ~step /\ At("waiting") # {}) => pausing
Unlost == [][\A i \in Ids : (Finish /\ interrupt /\ i \in InHand /\ i # Head /\ i \notin stopped)
              => phase'[i] # "done"]_vars
Resumed == [][Paused => unrelated' # "done"]_vars
Pausing == \A i \in Ids : (phase[i] = "waiting") ~> (phase[i] # "waiting")
=============================================================================
