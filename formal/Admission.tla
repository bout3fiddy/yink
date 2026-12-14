----------------------------- MODULE Admission -----------------------------
EXTENDS Naturals
\* Spend a guest QR once. Approval creates a session before the guest polls.
\* Revocation may happen in that gap. The shorter knock lease can expire first.
CONSTANTS Reissue, KeepAccess, WrongBoard
VARIABLES invite, knock, active, delivered, revoked, usable
vars == <<invite,knock,active,delivered,revoked,usable>>
Init == /\ invite = TRUE /\ knock = "none" /\ active = FALSE /\ delivered = 0 /\ revoked = FALSE /\ usable = FALSE
Knock == /\ invite /\ invite' = FALSE /\ knock' = "waiting"
         /\ UNCHANGED <<active,delivered,revoked,usable>>
Admit == /\ knock = "waiting" /\ knock' = "approved" /\ active' = TRUE
         /\ UNCHANGED <<invite,delivered,revoked,usable>>
Deny == /\ knock = "waiting" /\ knock' = "denied"
        /\ UNCHANGED <<invite,active,delivered,revoked,usable>>
Poll == IF knock = "approved" /\ active THEN
          /\ knock' = IF Reissue THEN knock ELSE "none"
          /\ delivered' = delivered+1 /\ usable' = TRUE /\ UNCHANGED <<active,revoked,invite>>
        ELSE UNCHANGED vars
Kick == /\ active /\ active' = FALSE /\ revoked' = TRUE /\ usable' = (KeepAccess /\ usable)
        /\ knock' = IF knock = "approved" THEN "denied" ELSE knock
        /\ UNCHANGED <<invite,delivered>>
Elsewhere == IF WrongBoard /\ active THEN Kick ELSE UNCHANGED vars
Age == /\ invite' = FALSE /\ knock' = "none"
       /\ UNCHANGED <<active,delivered,revoked,usable>>
End == /\ invite' = FALSE /\ knock' = "none" /\ active' = FALSE /\ usable' = FALSE
       /\ revoked' = (revoked \/ active) /\ UNCHANGED delivered
Restart == /\ (invite \/ active \/ knock # "none") /\ End
Expire == /\ active /\ End
Next == Knock \/ Admit \/ Deny \/ Poll \/ Kick \/ Elsewhere \/ Age \/ End \/ Restart \/ Expire
Spec == Init /\ [][Next]_vars
Once == delivered \in 0..1
Access == usable = (active /\ delivered = 1) /\ (revoked => ~active)
Scoped == [][Elsewhere => UNCHANGED vars]_vars
=============================================================================
