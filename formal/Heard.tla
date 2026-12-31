------------------------------- MODULE Heard -------------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS CutStep, OverPerson, DropWork, NeverLet, KeepCount
VARIABLES work, step, pausing, person, agent
vars == <<work, step, pausing, person, agent>>
Ids == {1,2}
At(a, s) == {i \in Ids : a[i] = s}
First(set) == CHOOSE i \in set : \A j \in set : i <= j
Letting(a) == At(a, "let") \cup At(a, "heard") # {}
Clear(st, p, a) == /\ work = "running" /\ ~pausing /\ (CutStep \/ ~st) /\ ~NeverLet
                   /\ (OverPerson \/ p # "open") /\ ~Letting(a) /\ At(a, "due") # {}
LetIn(a) == [i \in Ids |-> IF a[i] \in {"waiting","due"} THEN "let" ELSE a[i]]
Settle(st, p, a) == /\ pausing' = (pausing \/ Clear(st, p, a))
                    /\ agent' = IF Clear(st, p, a) THEN LetIn(a) ELSE a
Init == /\ work = "running" /\ step = FALSE /\ pausing = FALSE
        /\ person = "none" /\ agent = [i \in Ids |-> "none"]
Ask(i) == /\ agent[i] = "none" /\ (i = 2 => agent[1] # "none") /\ work # "done"
          /\ Settle(step, person, [agent EXCEPT ![i] = "waiting"])
          /\ UNCHANGED <<work,step,person>>
Age == /\ At(agent, "waiting") # {} /\ ~pausing /\ person \notin {"open","held"}
       /\ work # "done"
       /\ Settle(step, person, [i \in Ids |-> IF agent[i] = "waiting" THEN "due" ELSE agent[i]])
       /\ UNCHANGED <<work,step,person>>
Tick == /\ Clear(step, person, agent) /\ Settle(step, person, agent)
        /\ UNCHANGED <<work,step,person>>
StepBegin == /\ work = "running" /\ ~step /\ ~pausing /\ step' = TRUE
             /\ UNCHANGED <<work,pausing,person,agent>>
StepEnd == /\ step /\ step' = FALSE /\ Settle(FALSE, person, agent)
           /\ UNCHANGED <<work,person>>
Write == /\ person = "none" /\ work # "done"
         /\ person' = IF pausing \/ work = "aside" THEN "held" ELSE "open"
         /\ pausing' = (pausing \/ work = "aside")
         /\ UNCHANGED <<work,step,agent>>
Word == /\ person = "open" /\ person' = "answered" /\ UNCHANGED <<work,step,pausing,agent>>
Anew(a) == [i \in Ids |-> IF a[i] = "due" /\ ~KeepCount THEN "waiting" ELSE a[i]]
Resume(a) == /\ work' = "running" /\ step' = FALSE
             /\ LET due == At(Anew(a), "due") # {} /\ ~NeverLet
                IN pausing' = due /\ agent' = IF due THEN LetIn(a) ELSE Anew(a)
Hand(a, set, s) == [Anew(a) EXCEPT ![First(set)] = s]
Paused ==
    /\ pausing
    /\ IF person = "held"
       THEN /\ work' = "running" /\ person' = "open" /\ pausing' = FALSE /\ step' = FALSE
            /\ agent' = [i \in Ids |-> IF agent[i] \in {"heard","let","due"} THEN "waiting" ELSE agent[i]]
       ELSE /\ work' = IF DropWork THEN "done" ELSE "aside"
            /\ pausing' = FALSE /\ step' = FALSE
            /\ agent' = Hand(agent, At(agent, "let"), "heard")
            /\ UNCHANGED person
Heed == /\ At(agent, "heard") # {} /\ ~pausing
        /\ LET a == [i \in Ids |-> IF agent[i] = "heard" THEN "done" ELSE agent[i]]
               held == At(a, "waiting") \cup At(a, "due")
           IN IF At(a, "let") # {}
              THEN agent' = Hand(a, At(a, "let"), "heard") /\ UNCHANGED <<work,step,pausing>>
              ELSE IF work = "aside" THEN Resume(a)
              ELSE /\ agent' = IF held = {} THEN a ELSE Hand(a, held, "heard")
                   /\ UNCHANGED <<work,step,pausing>>
        /\ UNCHANGED person
Finish == /\ work = "running" /\ ~step /\ person # "held" /\ work' = "done"
          /\ pausing' = FALSE /\ person' = IF person = "open" THEN "answered" ELSE person
          /\ LET held == Ids \ (At(agent, "none") \cup At(agent, "done"))
             IN agent' = IF held = {} THEN agent ELSE Hand(agent, held, "heard")
          /\ UNCHANGED step
Next == Age \/ Tick \/ StepBegin \/ StepEnd \/ Write \/ Word \/ Paused \/ Heed \/ Finish
        \/ (\E i \in Ids : Ask(i)) \/ (work = "done" /\ At(agent, "heard") = {} /\ UNCHANGED vars)
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(Age) /\ WF_vars(Tick) /\ WF_vars(StepEnd)
        /\ WF_vars(Word) /\ WF_vars(Paused) /\ WF_vars(Heed)
Alone == Cardinality(At(agent, "heard")) + (IF work = "running" THEN 1 ELSE 0) <= 1
Unbroken == pausing => ~step
PersonFirst == /\ (person = "open" => ~pausing) /\ (person = "held" => pausing)
Aside == work = "aside" => At(agent, "heard") # {}
Resumed == [][Paused => work' # "done"]_vars
Fair == [][(work = "aside" /\ work' = "running") => ~pausing']_vars
Heard == \A i \in Ids : (agent[i] = "waiting") ~> (agent[i] = "done")
Returned == (work = "aside") ~> (work = "running")
=============================================================================
