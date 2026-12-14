----------------------------- MODULE History -----------------------------
EXTENDS Naturals
\* One shared Undo, up to Limit queued taps. HTTP and room are independent.
CONSTANTS Limit, EarlyDrain, LeakTimer, ForgetForeign
VARIABLES phase, taps, timer, request, edited, settled
vars == <<phase,taps,timer,request,edited,settled>>
Init == /\ phase = "ready" /\ taps = 0 /\ timer = FALSE /\ request = FALSE /\ edited = FALSE /\ settled = FALSE
Ask == /\ phase = "ready" /\ phase' = "asking" /\ request' = TRUE
       /\ UNCHANGED <<taps,timer,edited,settled>>
Busy == phase \in {"asking","taken","confirming","abandoned"}
Tap == /\ Busy /\ taps' = IF taps < Limit THEN taps+1 ELSE taps
       /\ UNCHANGED <<phase,request,timer,edited,settled>>
Draw == /\ Busy /\ taps' = 0 /\ edited' = (phase # "abandoned")
        /\ UNCHANGED <<phase,request,timer,settled>>
Finish(ok) ==
    /\ phase' = "idle" /\ request' = FALSE /\ edited' = FALSE /\ settled' = ok
    /\ timer' = (timer /\ LeakTimer)
    /\ taps' = IF ok \/ phase = "abandoned" THEN taps ELSE 0
Marker == \/ /\ phase = "asking" /\ phase' = "taken"
              /\ UNCHANGED <<taps,request,timer,edited,settled>>
          \/ /\ phase = "confirming" /\ Finish(TRUE)
Reply == \/ /\ phase = "asking"
             /\ IF EarlyDrain THEN Finish(TRUE)
                ELSE /\ phase' = "confirming" /\ timer' = TRUE /\ request' = FALSE
                     /\ UNCHANGED <<taps,edited,settled>>
         \/ /\ phase \in {"taken","abandoned"} /\ Finish(phase = "taken")
Fail == /\ request /\ Finish(phase = "taken")
Foreign == /\ Busy
           /\ IF request THEN
                /\ phase' = "abandoned" /\ edited' = FALSE
                /\ taps' = IF ForgetForeign THEN taps ELSE 0
                /\ UNCHANGED <<settled,timer,request>>
              ELSE Finish(FALSE)
Timeout == IF timer THEN Finish(FALSE) ELSE UNCHANGED vars
Drain == /\ phase = "idle" /\ taps > 0 /\ taps' = taps-1
         /\ UNCHANGED <<phase,request,timer,edited,settled>>
Next == Ask \/ Tap \/ Draw \/ Marker \/ Reply \/ Fail \/ Foreign \/ Timeout \/ Drain
Spec == Init /\ [][Next]_vars /\ WF_vars(Timeout) /\ WF_vars(Drain)
Bounded == taps \in 0..Limit
Effects == /\ timer = (phase = "confirming")
           /\ request = (phase \in {"asking","taken","abandoned"})
Both == [][(~settled /\ settled') => phase \in {"taken","confirming"}]_vars
Cancel == [][(phase # "abandoned" /\ phase' = "abandoned") => taps' = 0]_vars
NoStuckTimer == timer ~> ~timer
Empties == (phase = "idle") ~> (taps = 0)
=============================================================================
