----------------------------- MODULE Opening -----------------------------
EXTENDS Naturals
\* Parts travel in order on one socket. Flush on view switch. Only the
\* store, not network delivery, confirms the last record. Loss can occur
\* between any two actions including after the last batch was handed over.
\* Each arriving part resets the idle wait counter, even while hurried.
CONSTANTS Parts, EarlyWhole, ResumePartial, SkipFlush, HurryKeepsWaits
VARIABLES arrived, told, hurry, stored, whole, phase, full, waits
vars == <<arrived,told,hurry,stored,whole,phase,full,waits>>
Init == /\ arrived = 0 /\ told = 0 /\ hurry = FALSE /\ stored = FALSE
        /\ whole = FALSE /\ phase = "online" /\ full = FALSE /\ waits = 0
Part == /\ phase = "online" /\ arrived < Parts /\ arrived' = arrived+1
        /\ told' = IF hurry THEN arrived' ELSE told
        /\ waits' = IF hurry /\ HurryKeepsWaits THEN waits ELSE 0
        /\ UNCHANGED <<hurry,stored,whole,phase,full>>
Turn == /\ phase = "online"
        /\ told' = IF told < arrived THEN told+1 ELSE told
        /\ whole' = (told = Parts /\ (stored \/ EarlyWhole))
        /\ waits' = IF told < arrived \/ (told = Parts /\ (stored \/ EarlyWhole)) THEN 0 ELSE waits
        /\ UNCHANGED <<arrived,hurry,stored,phase,full>>
Wait == /\ phase = "online" /\ ~whole /\ told = arrived /\ ~(told = Parts /\ stored)
        /\ IF waits = 0
           THEN /\ waits' = 1 /\ phase' = "online"
           ELSE /\ waits' = 0 /\ phase' = "offline"
        /\ UNCHANGED <<arrived,told,hurry,stored,whole,full>>
Switch == /\ phase = "online" /\ hurry' = TRUE
          /\ told' = IF SkipFlush THEN told ELSE arrived
          /\ UNCHANGED <<arrived,stored,whole,phase,full,waits>>
Apply == /\ phase = "online" /\ told = Parts /\ stored' = TRUE
         /\ UNCHANGED <<arrived,told,hurry,whole,phase,full,waits>>
Loss == /\ phase = "online" /\ phase' = "offline" /\ waits' = 0
        /\ UNCHANGED <<arrived,told,hurry,stored,whole,full>>
Connect == /\ phase = "offline" /\ phase' = "connecting"
           /\ full' = (~whole /\ ~ResumePartial)
           /\ UNCHANGED <<arrived,told,hurry,stored,whole,waits>>
Replace == /\ phase = "connecting" /\ phase' = "replaced"
           /\ stored' = TRUE /\ whole' = TRUE /\ told' = Parts /\ arrived' = Parts /\ waits' = 0
           /\ UNCHANGED <<hurry,full>>
Rest == /\ phase = "replaced" /\ UNCHANGED vars
Next == Part \/ Turn \/ Wait \/ Switch \/ Apply \/ Loss \/ Connect \/ Replace \/ Rest
Spec == Init /\ [][Next]_vars /\ WF_vars(Turn) /\ WF_vars(Replace)
Ordered == told <= arrived /\ arrived <= Parts /\ (hurry => told = arrived)
Complete == whole => stored /\ told = Parts
Reconnect == (phase = "connecting" /\ ~whole) => full
Confirmed == (stored /\ phase = "online") ~> (whole \/ phase # "online")
Progress == [][arrived' > arrived /\ phase = "online" => waits' = 0]_vars
=============================================================================
