----------------------------- MODULE Resume -----------------------------
\* One host taking over a sleeping agent. One idle interval may pass while
\* connecting, listening, hearing a recording, or reconnecting. A request
\* delivered to the host wakes the thinker; its work is outside this model.
CONSTANTS CountDial, CountHearing, KeepQuiet
VARIABLES stream, idle, quiet, host
vars == <<stream, idle, quiet, host>>
Init == /\ stream = "dial" /\ host = "waiting"
        /\ idle = FALSE /\ quiet = FALSE

Open == /\ stream = "dial" /\ stream' = "open"
        /\ idle' = (KeepQuiet /\ idle) /\ quiet' = FALSE /\ UNCHANGED host
Drop == /\ stream \in {"open","hearing"} /\ stream' = "dial"
        /\ idle' = (KeepQuiet /\ idle) /\ quiet' = FALSE /\ UNCHANGED host
Frame == /\ stream = "open" /\ stream' = "hearing"
         /\ idle' = FALSE /\ quiet' = FALSE /\ UNCHANGED host
Give == /\ stream = "hearing" /\ host' = "awake"
        /\ UNCHANGED <<stream, idle, quiet>>

\* Tick represents a whole interval without a change of state. Quiet is
\* the independent record of whether the current connection had that turn.
Tick == /\ idle' = (stream = "open" \/ (CountDial /\ stream = "dial")
                    \/ (CountHearing /\ stream = "hearing"))
        /\ quiet' = (stream = "open") /\ UNCHANGED <<stream,host>>
Rest == /\ idle /\ host' = "asleep" /\ UNCHANGED <<stream,idle,quiet>>
Next == /\ host = "waiting" /\ (Open \/ Drop \/ Frame \/ Give \/ Tick \/ Rest)
Spec == Init /\ [][Next]_vars
Listened == host = "asleep" => (stream = "open" /\ quiet)
=============================================================================
