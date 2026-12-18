----------------------------- MODULE Resume -----------------------------
\* One host taking over a sleeping agent. One idle interval may pass while
\* connecting, listening, hearing a recording, or reconnecting. A request
\* delivered to the host wakes the thinker. Follow one worker of the awake
\* host, including a helper that outlives the request that started it.
EXTENDS Naturals
CONSTANTS CountDial, CountHearing, KeepQuiet, OmitHelperStep, CountRestart,
          KeepWorker, RestartAfterStop, OldProgress
VARIABLES stream, idle, quiet, host
listener == <<stream, idle, quiet, host>>
ListenInit == /\ stream = "dial" /\ host = "waiting"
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
Listen == /\ host = "waiting" /\ (Open \/ Drop \/ Frame \/ Give \/ Tick \/ Rest)
Listened == host = "asleep" => (stream = "open" /\ quiet)

\* An owner may stop or lose its grant even while waiting for a child to
\* exit. Each start issues a fresh worker grant. Zero means none. Two ticks
\* of silence cost the grant. Five instants allow two consecutive restarts.
VARIABLES now, kind, wanted, starts, grant, stops, finished, last, armed, front
worker == <<now, kind, wanted, starts, grant, stops, finished, last, armed, front>>
vars == <<listener, worker>>
Roles == {"agent", "helper", "voice"}
Limit == 2
Init == /\ ListenInit /\ now = 1 /\ kind = "none" /\ wanted = TRUE
        /\ starts = 0 /\ grant = 0 /\ stops = 0 /\ finished = 0
        /\ last = 0 /\ armed = 0 /\ front = [state |-> "idle", at |-> 0]

Start == /\ wanted /\ starts = 0 /\ kind' \in Roles
         /\ starts' = 1 /\ grant' = 1 /\ last' = now /\ armed' = now
         /\ UNCHANGED <<now, wanted, stops, finished, front>>

\* The first step resumes a rested process (idle or waiting for the person).
\* A delayed line from a previous child has no authority over this one.
Progress(g, working) ==
    IF g = grant \/ (OldProgress /\ grant # 0) THEN
      /\ last' = IF working THEN now ELSE 0
      /\ armed' = last'
      /\ UNCHANGED <<now, kind, wanted, starts, grant, stops, finished, front>>
    ELSE UNCHANGED worker

Advance ==
    /\ now < 5 /\ now' = now + 1
    /\ IF armed # 0 /\ now' >= armed + Limit THEN
         /\ grant' = IF KeepWorker THEN grant ELSE 0
         /\ stops' = IF KeepWorker THEN stops ELSE stops + 1
         /\ armed' = 0
       ELSE UNCHANGED <<grant, stops, armed>>
    /\ UNCHANGED <<kind, wanted, starts, finished, last, front>>

End == /\ wanted /\ wanted' = FALSE
       /\ stops' = stops + (IF grant = 0 THEN 0 ELSE 1)
       /\ grant' = 0 /\ last' = 0 /\ armed' = 0
       /\ UNCHANGED <<now, kind, starts, finished, front>>

\* A normal exit releases without killing. Only the exit of the silenced
\* process can start its successor. Starting buys time but is no progress.
Exit(g) ==
    IF g # starts THEN UNCHANGED worker
    ELSE IF grant # 0 THEN
      /\ wanted' = FALSE /\ finished' = 1 /\ grant' = 0 /\ last' = 0 /\ armed' = 0
      /\ UNCHANGED <<now, kind, starts, stops, front>>
    ELSE IF wanted \/ (RestartAfterStop /\ finished = 0) THEN
      /\ starts' = starts + 1 /\ grant' = starts' /\ armed' = now
      /\ last' = IF CountRestart THEN now ELSE last
      /\ UNCHANGED <<now, kind, wanted, stops, finished, front>>
    ELSE UNCHANGED worker

\* The foreground request can finish or ask a question independently. Home
\* reads never advance a heartbeat. Voice has no agent row of its own.
Request == /\ kind = "helper"
           /\ \E s \in {"idle", "working", "asks"} :
                front' = [state |-> s, at |-> CASE s = "idle" -> 0
                                               [] s = "asks" -> front.at
                                               [] OTHER -> now]
           /\ UNCHANGED <<now, kind, wanted, starts, grant, stops, finished, last, armed>>
Showing == IF front.state # "idle" THEN front.state
           ELSE IF kind # "voice" /\ last # 0 THEN "working" ELSE "idle"
ShownStep == IF front.state # "idle" THEN front.at
             ELSE IF kind = "helper" /\ OmitHelperStep THEN 0 ELSE last
ShownQuiet == Showing = "working" /\ ShownStep # 0 /\ now >= ShownStep + Limit

Depart == \E g \in 1..starts : Exit(g)
Silent == wanted /\ starts # 0 /\ grant = 0
Work == Start \/ Advance \/ End \/ Request \/ Depart
        \/ (\E g \in 1..starts, working \in BOOLEAN : Progress(g, working))
Next == (Listen /\ UNCHANGED worker) \/ (host = "awake" /\ Work /\ UNCHANGED listener)
Spec == Init /\ [][Next]_vars /\ WF_vars(Silent /\ Depart /\ UNCHANGED listener)

Visible == /\ front.state # "idle" =>
                /\ Showing = front.state /\ ShownStep = front.at
                /\ ShownQuiet = (front.state = "working" /\ now >= front.at + Limit)
           /\ front.state = "idle" =>
                /\ (Showing = "working") = (kind \in {"agent","helper"} /\ last # 0)
                /\ ShownQuiet = (kind \in {"agent","helper"} /\ last # 0 /\ now >= last + Limit)
Owned == /\ grant # 0 => (wanted /\ grant = starts)
         /\ ~wanted => (last = 0 /\ armed = 0)
         /\ armed # 0 => (grant # 0 /\ now < armed + Limit)
         /\ grant # 0 => ((last = 0) = (armed = 0))
Once == starts = stops + finished + (IF grant # 0 THEN 1 ELSE 0)
TimedOut == Silent => (last # 0 /\ now >= last + Limit)
Current == [][\A g \in 1..starts :
                /\ g # grant => ~(Progress(g, TRUE) \/ Progress(g, FALSE))
                /\ g # starts => ~Exit(g)]_vars
StillQuiet == [][(Silent /\ starts' > starts) => last' = last]_vars
Replaced == Silent ~> (~wanted \/ grant # 0)
=============================================================================
