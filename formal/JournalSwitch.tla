--------------------------- MODULE JournalSwitch ---------------------------
EXTENDS Naturals
\* A legacy event journal is replaced by a complete database in the same
\* path. The file boundary and SQLite's commit boundary each have one owner.
\* A crash loses temporary work. A lost acknowledgement can follow a commit.
CONSTANTS PublishEarly, ReadTemp, DropOld
VARIABLES disk, prepared, visible, confirmed, next, serving
vars == <<disk,prepared,visible,confirmed,next,serving>>
\* Version 1 is the existing file. Versions 2 and 3 include earlier events.
Init == /\ disk = 1 /\ prepared = 0 /\ visible = 1 /\ confirmed = 1
        /\ next = "idle" /\ serving = TRUE
Begin ==
    /\ serving /\ next = "idle" /\ disk < 3
    /\ next' = IF disk = 1 THEN "staging" ELSE "transaction"
    /\ prepared' = disk + 1
    /\ visible' = IF PublishEarly THEN prepared' ELSE visible
    /\ UNCHANGED <<disk,confirmed,serving>>
Publish ==
    /\ serving /\ prepared > 0 /\ next \in {"staging","transaction"}
    /\ disk' = IF DropOld /\ next = "staging" THEN 0 ELSE prepared
    /\ prepared' = 0 /\ next' = "committed" /\ serving' = FALSE
    /\ UNCHANGED <<visible,confirmed>>
Confirm ==
    /\ next = "committed" /\ next' = "idle" /\ serving' = TRUE
    /\ confirmed' = disk /\ visible' = disk /\ UNCHANGED <<disk,prepared>>
Fail ==
    /\ next \in {"staging","transaction"} /\ next' = "idle" /\ prepared' = 0
    /\ UNCHANGED <<disk,visible,confirmed,serving>>
Crash ==
    /\ next # "opening" /\ next' = "opening" /\ serving' = FALSE
    /\ UNCHANGED <<disk,prepared,visible,confirmed>>
Recover ==
    /\ next = "opening" /\ next' = "idle" /\ serving' = TRUE
    /\ visible' = IF ReadTemp /\ prepared > 0 THEN prepared ELSE disk
    /\ prepared' = 0 /\ UNCHANGED <<disk,confirmed>>
Next == Begin \/ Publish \/ Confirm \/ Fail \/ Crash \/ Recover
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover) /\ WF_vars(Confirm)
Preserved == confirmed <= disk /\ disk >= 1
Published == serving => visible = disk
Sequential == [][disk' = disk \/ disk' = disk+1]_vars
Reopens == (~serving) ~> serving
=============================================================================
