----------------------------- MODULE Rollback ----------------------------
EXTENDS Naturals
\* The first upgrade keeps the flat package. A fresh install needs a download.
CONSTANTS DropFlat, SettingsOnly, AcceptEmpty, LeaveStopped
VARIABLES source, phase, link, service, address, seen
vars == <<source, phase, link, service, address, seen>>
boards == {"default", "edited"}
Init == /\ source \in {"flat", "fresh"}
        /\ phase = "new" /\ link = 2 /\ service = 2 /\ address = "original" /\ seen = boards
Select ==
    /\ phase = "new"
    /\ phase' = IF source = "flat" /\ ~DropFlat THEN "ready" ELSE "fetch"
    /\ UNCHANGED <<source,link,service,address,seen>>
Fetch ==
    /\ phase = "fetch" /\ phase' \in {"ready","refused"}
    /\ UNCHANGED <<source,link,service,address,seen>>
Switch ==
    /\ phase = "ready" /\ phase' = "checking" /\ link' = 1
    /\ service' \in {0,1}
    /\ address' = IF SettingsOnly THEN "defaults" ELSE "original"
    /\ seen' \in IF service' = 0 THEN {{}} ELSE {{"default"},boards}
    /\ UNCHANGED source
Check ==
    /\ phase = "checking"
    /\ IF service = 1 /\ (seen = boards \/ AcceptEmpty)
       THEN /\ phase' = "old" /\ UNCHANGED <<link,service,address,seen>>
       ELSE /\ phase' = "refused" /\ link' = 2
            /\ service' = IF LeaveStopped THEN 0 ELSE 2
            /\ address' = "original" /\ seen' = boards
    /\ UNCHANGED source
Forward ==
    /\ phase = "old" /\ phase' = "new" /\ link' = 2 /\ service' = 2
    /\ UNCHANGED <<source,address,seen>>
Spec == Init /\ [][Select \/ Fetch \/ Switch \/ Check \/ Forward \/ UNCHANGED vars]_vars
Kept == source = "flat" => phase # "fetch"
SameHome == phase = "checking" /\ service = 1 => address = "original"
Complete == phase = "old" => service = 1 /\ link = 1 /\ seen = boards
Restored == phase \in {"new","refused"} => service = 2 /\ link = 2 /\ address = "original" /\ seen = boards
=============================================================================
