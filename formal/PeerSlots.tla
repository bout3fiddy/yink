--------------------------- MODULE PeerSlots ---------------------------
\* One device, two simultaneous meetings. Every child occupies a slot until exit,
\* including children detached from the meeting table during shutdown.
EXTENDS Naturals
CONSTANTS FreeOnClose, StaleReply, FailedProbe
VARIABLES paired, active, retiring, ready, leak
vars == <<paired, active, retiring, ready, leak>>
Init == /\ paired = TRUE /\ active = 0 /\ retiring = 0
        /\ ready = "pending" /\ leak = FALSE
Probe == /\ ready = "pending"
         /\ ready' \in {"ok", "failed"}
         /\ UNCHANGED <<active, retiring, paired, leak>>
Start == /\ paired /\ (ready = "ok" \/ (FailedProbe /\ ready = "failed"))
         /\ active + (IF FreeOnClose THEN 0 ELSE retiring) < 2
         /\ active' = active + 1
         /\ UNCHANGED <<retiring, ready, paired, leak>>
Close == /\ active > 0 /\ active' = active - 1 /\ retiring' = retiring + 1
         /\ UNCHANGED <<paired, ready, leak>>
Revoke == /\ paired /\ paired' = FALSE
          /\ retiring' = retiring + active /\ active' = 0
          /\ UNCHANGED <<ready, leak>>
Exit == /\ retiring > 0 /\ retiring' = retiring - 1
        /\ UNCHANGED <<paired, active, ready, leak>>
Reply == /\ active > 0 \/ (StaleReply /\ retiring > 0)
         /\ leak' = (leak \/ ~paired)
         /\ UNCHANGED <<paired, active, retiring, ready>>
Idle == /\ (~paired \/ ready = "failed") /\ retiring = 0 /\ UNCHANGED vars
Next == Idle \/ Probe \/ Start \/ Close \/ Exit \/ Revoke \/ Reply
Spec == Init /\ [][Next]_vars
Capacity == active + retiring <= 2
Available == active = 0 \/ ready = "ok"
Revoked == ~leak /\ (paired \/ active = 0)
===========================================================================
