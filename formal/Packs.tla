----------------------------- MODULE Packs -----------------------------
EXTENDS Naturals
\* A shelf update, board assignment and the global switch can each change
\* between messages. A running agent learns the current version on its next turn.
CONSTANTS TellDisabled, SkipUpdate, NeverWithdraw
VARIABLES enabled, given, version, told, note
vars == <<enabled,given,version,told,note>>
Init == /\ enabled = FALSE /\ given = FALSE /\ version = 0 /\ told = 0 /\ note = "none"
Switch == /\ enabled' = ~enabled /\ UNCHANGED <<given,version,told,note>>
Assign == /\ enabled /\ version # 0 /\ given' = ~given
          /\ UNCHANGED <<enabled,version,told,note>>
Install == /\ enabled /\ version < 2 /\ version' = version+1
           /\ UNCHANGED <<enabled,given,told,note>>
Message ==
    /\ LET next == IF (enabled \/ TellDisabled) /\ given THEN version ELSE 0
       IN /\ told' = IF NeverWithdraw /\ next = 0 THEN told ELSE next
          /\ note' = CASE next = told -> "none"
                        [] next = 0 -> "withdraw"
                        [] OTHER -> IF SkipUpdate /\ told > 0 THEN "none" ELSE "page"
    /\ UNCHANGED <<enabled,given,version>>
Restart == /\ told' = 0 /\ note' = "none" /\ UNCHANGED <<enabled,given,version>>
Next == Switch \/ Assign \/ Install \/ Message \/ Restart
Spec == Init /\ [][Next]_vars
Known == told \in 0..version /\ (given => version > 0)
Gate == [][Message /\ ~enabled => told' = 0]_vars
Replace == [][(told' > 0 /\ told' # told) => note' = "page"]_vars
Withdraw == [][(Message /\ told > 0 /\ ~given) => note' = "withdraw" /\ told' = 0]_vars
=============================================================================
