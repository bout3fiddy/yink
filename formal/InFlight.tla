------------------------------ MODULE InFlight ------------------------------
\* One request and one socket of a paired device or guest. Work between two waits
\* is a single step, as the server runs it. The body, a file, a queue or a change
\* can each be a wait, any number of times, and access can end in every one of them.
\* A lease's timer may run before its end, as when the clock is set back.
CONSTANTS ActUnasked, AnswerUnasked, OpenUnasked, LeaveOpen, LapseEarly
VARIABLES access, request, socket, acted, told
vars == <<access, request, socket, acted, told>>
Init == /\ access = TRUE /\ request = "waiting" /\ socket = "opening"
        /\ acted = FALSE /\ told = FALSE
Remove == /\ access /\ access' = FALSE
          /\ socket' = IF socket = "live" /\ ~LeaveOpen THEN "closed" ELSE socket
          /\ UNCHANGED <<request, acted, told>>
Act == /\ request = "waiting" /\ (access \/ ActUnasked)
       /\ acted' = (acted \/ ~access) /\ UNCHANGED <<access, request, socket, told>>
Answer == /\ request = "waiting" /\ (access \/ AnswerUnasked) /\ request' = "answered"
          /\ told' = (told \/ ~access) /\ UNCHANGED <<access, socket, acted>>
Refuse == /\ request = "waiting" /\ ~access /\ request' = "refused"
          /\ UNCHANGED <<access, socket, acted, told>>
\* A device that forgets itself is told that it did: its access and its request end in one step.
Leave == /\ request = "waiting" /\ access /\ access' = FALSE /\ request' = "answered"
         /\ socket' = IF socket = "live" THEN "closed" ELSE socket
         /\ UNCHANGED <<acted, told>>
Open == /\ socket = "opening"
        /\ socket' = IF access \/ OpenUnasked THEN "live" ELSE "closed"
        /\ UNCHANGED <<access, request, acted, told>>
Message == /\ socket = "live" /\ acted' = (acted \/ ~access)
           /\ UNCHANGED <<access, request, socket, told>>
Lapse == /\ socket = "live" /\ socket' = IF ~access \/ LapseEarly THEN "closed" ELSE socket
         /\ UNCHANGED <<access, request, acted, told>>
Idle == request # "waiting" /\ UNCHANGED vars
Next == Remove \/ Act \/ Answer \/ Refuse \/ Leave \/ Open \/ Message \/ Lapse \/ Idle
Spec == Init /\ [][Next]_vars
Still == ~acted
Quiet == ~told
Closed == socket = "live" => access
Kept == socket = "closed" => ~access
=============================================================================
