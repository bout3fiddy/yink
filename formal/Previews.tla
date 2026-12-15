------------------------------ MODULE Previews ------------------------------
EXTENDS Naturals
\* One board and page. Two content hashes, an unshareable view, an old
\* upload, an optional file that can be lost, and an owner who can leave.
CONSTANTS TrustDisk, TrustStart
VARIABLES page, disk, live, pending, owner, served
vars == <<page, disk, live, pending, owner, served>>
Init == /\ page = 1 /\ disk = 0 /\ live = 0
        /\ pending = 0 /\ owner = TRUE /\ served = 0
Edit == /\ page' \in {0, 1, 2}
        /\ UNCHANGED <<disk, live, pending, owner, served>>
Begin == /\ owner /\ pending' = page
         /\ UNCHANGED <<disk, live, page, owner, served>>
Finish == /\ pending > 0
          /\ live' = IF (owner \/ TrustStart) /\ pending = page THEN pending ELSE live
          /\ pending' = 0 /\ UNCHANGED <<page, disk, owner, served>>
Leave == /\ owner' = ~owner
         /\ UNCHANGED <<page, disk, live, pending, served>>
Close == /\ disk' \in {disk, 0, IF live = page THEN live ELSE 0}
         /\ live' = 0 /\ pending' = 0 /\ UNCHANGED <<page, owner, served>>
Read == /\ served' = IF ~owner THEN 0
                    ELSE IF live = page THEN live
                    ELSE IF TrustDisk \/ disk = page THEN disk ELSE 0
        /\ UNCHANGED <<page, disk, live, pending, owner>>
Next == Edit \/ Begin \/ Finish \/ Leave \/ Close \/ Read
Spec == Init /\ [][Next]_vars
Current == [][served' = served \/ served' = 0 \/ (owner /\ served' = page)]_vars
Authorized == [][live' = live \/ live' = 0 \/ owner]_vars
=============================================================================
