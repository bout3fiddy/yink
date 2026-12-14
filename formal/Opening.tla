----------------------------- MODULE Opening -----------------------------
EXTENDS Naturals
\* Parts travel in order on one socket. Flush on view switch. Only the
\* store, not network delivery, confirms the last record. Loss can occur
\* between any two actions including after the last batch was handed over.
CONSTANTS Parts, EarlyWhole, ResumePartial, SkipFlush
VARIABLES arrived, told, hurry, stored, whole, phase, full
vars == <<arrived,told,hurry,stored,whole,phase,full>>
Init == /\ arrived = 0 /\ told = 0 /\ hurry = FALSE /\ stored = FALSE
        /\ whole = FALSE /\ phase = "online" /\ full = FALSE
Part == /\ phase = "online" /\ arrived < Parts /\ arrived' = arrived+1
        /\ told' = IF hurry THEN arrived' ELSE told
        /\ UNCHANGED <<hurry,stored,whole,phase,full>>
Turn == /\ phase = "online"
        /\ told' = IF told < arrived THEN told+1 ELSE told
        /\ whole' = (told = Parts /\ (stored \/ EarlyWhole))
        /\ UNCHANGED <<arrived,hurry,stored,phase,full>>
Switch == /\ phase = "online" /\ hurry' = TRUE
          /\ told' = IF SkipFlush THEN told ELSE arrived
          /\ UNCHANGED <<arrived,stored,whole,phase,full>>
Apply == /\ phase = "online" /\ told = Parts /\ stored' = TRUE
         /\ UNCHANGED <<arrived,told,hurry,whole,phase,full>>
Loss == /\ phase = "online" /\ phase' = "offline"
        /\ UNCHANGED <<arrived,told,hurry,stored,whole,full>>
Connect == /\ phase = "offline" /\ phase' = "connecting"
           /\ full' = (~whole /\ ~ResumePartial)
           /\ UNCHANGED <<arrived,told,hurry,stored,whole>>
Replace == /\ phase = "connecting" /\ phase' = "replaced"
           /\ stored' = TRUE /\ whole' = TRUE /\ told' = Parts /\ arrived' = Parts
           /\ UNCHANGED <<hurry,full>>
Rest == /\ phase = "replaced" /\ UNCHANGED vars
Next == Part \/ Turn \/ Switch \/ Apply \/ Loss \/ Connect \/ Replace \/ Rest
Spec == Init /\ [][Next]_vars /\ WF_vars(Turn) /\ WF_vars(Replace)
Ordered == told <= arrived /\ arrived <= Parts /\ (hurry => told = arrived)
Complete == whole => stored /\ told = Parts
Reconnect == (phase = "connecting" /\ ~whole) => full
Confirmed == (stored /\ phase = "online") ~> (whole \/ phase # "online")
=============================================================================
