----------------------------- MODULE Pairing -----------------------------
EXTENDS Naturals
\* Codes are volatile. A paired device survives restart. Forget invalidates
\* outstanding codes and persists revocation before the caller returns.
CONSTANTS Uses, LeaveCode, Volatile, ExtraUse
VARIABLES available, paired, used, revoked
vars == <<available,paired,used,revoked>>
Init == /\ available = TRUE /\ paired = 0 /\ used = 0 /\ revoked = 0
Pair == /\ available /\ used' = used+1 /\ paired' = paired+1
        /\ available' = (ExtraUse \/ used' < Uses) /\ UNCHANGED revoked
Forget == /\ paired > 0 /\ paired' = paired-1 /\ revoked' = revoked+1
          /\ available' = (LeaveCode /\ available) /\ UNCHANGED used
ForgetAll == /\ paired' = 0 /\ revoked' = used /\ available' = FALSE /\ UNCHANGED used
Expire == /\ available' = FALSE /\ UNCHANGED <<paired,used,revoked>>
Restart == /\ available' = FALSE /\ paired' = IF Volatile THEN 0 ELSE paired
           /\ UNCHANGED <<used,revoked>>
Next == Pair \/ Forget \/ ForgetAll \/ Expire \/ Restart
Spec == Init /\ [][Next]_vars
Spent == used <= Uses /\ (used = Uses => ~available)
Revoke == revoked > 0 => ~available
Persist == paired + revoked = used
=============================================================================
