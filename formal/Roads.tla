----------------------------- MODULE Roads -----------------------------
EXTENDS Naturals, FiniteSets
\* A board request waits for its first meeting. A background check of a blocked
\* network leaves requests refused until it returns. Only reads retry on loss.
\* The second gate at the handshake server knows whether a Mac is direct.
CONSTANTS RetryPost, BypassBlock, AcceptData, RetryFallback
CONSTANTS StopPolling, Recount, AckNew, ReserveLate
VARIABLES line, direct, verb, phase, tries, path, carried
road == <<line,direct,verb,phase,tries,path,carried>>

\* One meeting owns one exchange. Number the page's frames in discovery order.
\* The wire carries the candidates themselves. Retrying can extend the snapshot,
\* so its old ids still belong to the same meeting. Two ids fill the last two slots.
VARIABLES found, ack, sent, poll, delay, left, reserved, done, charged
exchange == <<found,ack,sent,poll,delay,left,reserved,done,charged>>
vars == <<road,exchange>>
Init == /\ line = "idle" /\ direct \in BOOLEAN /\ verb \in {"read","write"}
        /\ phase = "waiting" /\ tries = 0 /\ path = "none" /\ carried = FALSE
        /\ found = 0 /\ ack = 0 /\ sent = 0 /\ poll = "waiting"
        /\ delay = 1 /\ left = 1 /\ reserved = {} /\ done = {} /\ charged = 0
Meet == /\ line \in {"idle","unmet"} /\ line' = "meeting"
        /\ UNCHANGED <<direct,verb,phase,tries,path,carried,exchange>>
Result == /\ line \in {"meeting","blocked"} /\ line' \in {"open","unmet","off","blocked"}
          /\ found' = 0 /\ ack' = 0 /\ sent' = 0 /\ poll' = "waiting"
          /\ delay' = 1 /\ left' = 1 /\ reserved' = {} /\ done' = {} /\ charged' = 0
          /\ UNCHANGED <<direct,verb,phase,tries,path,carried>>

\* A tick is one ordinary poll interval. Only Result (open, refusal or the
\* independent meeting deadline) retires the exchange, even during backoff.
Find == /\ line = "meeting" /\ found < 2 /\ found' = found + 1
        /\ UNCHANGED <<road,ack,sent,poll,delay,left,reserved,done,charged>>
Tick == /\ line = "meeting" /\ poll = "waiting" /\ left > 0 /\ left' = left - 1
        /\ UNCHANGED <<road,found,ack,sent,poll,delay,reserved,done,charged>>
Poll == /\ line = "meeting" /\ poll = "waiting" /\ left = 0
        /\ poll' = "out" /\ sent' = found
        /\ UNCHANGED <<road,found,ack,delay,left,reserved,done,charged>>
\* Keep ids as an enumerated set in the labeled graph read by roads.ts.
Batch == {id \in {1,2} : ack < id /\ id <= sent}
Admit ==
    /\ poll = "out"
    /\ LET known == IF Recount THEN reserved \ done
                    ELSE IF ReserveLate THEN done ELSE reserved
           cost == Cardinality(Batch \ known)
       IN IF charged + cost > 2
          THEN /\ poll' = "full" /\ UNCHANGED <<reserved,charged>>
          ELSE /\ poll' = "accepted" /\ reserved' = reserved \cup Batch
               /\ charged' = charged + cost
    /\ UNCHANGED <<road,found,ack,sent,delay,left,done>>
\* RTC work can finish in any order, even after the page loses the reply.
Apply == /\ \E id \in reserved \ done : done' = done \cup {id}
         /\ UNCHANGED <<road,found,ack,sent,poll,delay,left,reserved,charged>>
Miss == /\ poll \in {"out","accepted"}
        /\ poll' = IF StopPolling THEN "stopped" ELSE "waiting"
        /\ delay' = IF delay < 4 THEN 2*delay ELSE 4
        /\ left' = delay'
        /\ UNCHANGED <<road,found,ack,sent,reserved,done,charged>>
Answer == /\ poll = "accepted" /\ Batch \subseteq done
          /\ ack' = IF AckNew THEN found ELSE sent
          /\ poll' = "waiting" /\ delay' = 1 /\ left' = 1
          /\ UNCHANGED <<road,found,sent,reserved,done,charged>>

Route ==
    /\ phase = "waiting" /\ line \in {"open","unmet","off","blocked"}
    /\ path' = CASE line = "open" -> "line"
                 [] tries > 0 /\ ~RetryFallback -> "refused"
                 [] line = "blocked" /\ ~BypassBlock -> "refused"
                 [] OTHER -> "handshake"
    /\ carried' = (path' = "handshake" /\ (~direct \/ AcceptData))
    /\ tries' = tries+1
    /\ phase' = IF path' = "line" THEN "sending" ELSE "ended"
    /\ UNCHANGED <<line,direct,verb,exchange>>
Loss == /\ phase = "sending" /\ line' = "idle"
        /\ phase' = IF (verb = "read" \/ RetryPost) /\ tries = 1 THEN "waiting" ELSE "ended"
        /\ UNCHANGED <<direct,verb,tries,path,carried,exchange>>
Finish == /\ phase \in {"waiting","sending"} /\ phase' = "ended"
          /\ UNCHANGED <<line,direct,verb,tries,path,carried,exchange>>
Rest == /\ phase = "ended" /\ UNCHANGED vars
Next == Meet \/ Result \/ Route \/ Loss \/ Finish \/ Rest
        \/ Find \/ Tick \/ Poll \/ Admit \/ Apply \/ Miss \/ Answer
Spec == Init /\ [][Next]_vars /\ WF_vars(Tick \/ Poll)
NoAutoPost == tries <= (IF verb = "read" THEN 2 ELSE 1)
OnlyDirect == direct => ~carried
RetryLine == [][(Route /\ tries = 1) => path' # "handshake"]_vars
Blocked == [][(Route /\ line = "blocked") => path' = "refused"]_vars
Once == /\ poll # "full" /\ charged = Cardinality(reserved)
        /\ done \subseteq reserved /\ reserved \subseteq 1..found
        /\ (poll = "accepted" => Batch \subseteq reserved)
Snapshot == [][ /\ (Poll => sent' = found /\ left = 0 /\ ack' = ack)
                /\ (Answer => ack' = sent /\ left' = 1 /\ delay' = 1)]_vars
Retry == [][Miss => /\ line' = "meeting" /\ poll' = "waiting"
                    /\ UNCHANGED <<found,ack,reserved,done,charged>>
                    /\ left' = delay' /\ delay' = (IF delay = 4 THEN 4 ELSE delay*2)]_vars
AsksAgain == (line = "meeting" /\ poll = "waiting") ~> (poll = "out" \/ line # "meeting")
=============================================================================
