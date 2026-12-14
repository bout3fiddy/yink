----------------------------- MODULE Release -----------------------------
EXTENDS Naturals
\* A push can overtake a gate. A tag names exactly the version commit
\* tested. A partial installation must never produce a success record.
CONSTANTS StaleTag, EarlyPublish, IgnoreFailure
VARIABLES main, candidate, passed, tagged, published, install, downloaded, exitOk
vars == <<main,candidate,passed,tagged,published,install,downloaded,exitOk>>
Init == /\ main = 1 /\ candidate = 0 /\ passed = 0 /\ tagged = 0
        /\ published = FALSE /\ install = "idle" /\ downloaded = FALSE /\ exitOk = FALSE
Push == /\ main < 3 /\ main' = main+1
        /\ UNCHANGED <<candidate,passed,tagged,published,install,downloaded,exitOk>>
Bump == /\ candidate = 0 /\ main < 3 /\ main' = main+1 /\ candidate' = main'
        /\ UNCHANGED <<passed,tagged,published,install,downloaded,exitOk>>
Green == /\ candidate > 0 /\ passed' = candidate
         /\ UNCHANGED <<main,candidate,tagged,published,install,downloaded,exitOk>>
Tag == /\ passed # 0 /\ tagged = 0 /\ tagged' = IF StaleTag THEN main ELSE passed
       /\ UNCHANGED <<main,candidate,passed,published,install,downloaded,exitOk>>
Publish == /\ (tagged # 0 \/ EarlyPublish) /\ published' = TRUE
           /\ UNCHANGED <<main,candidate,passed,tagged,install,downloaded,exitOk>>
Start == /\ published /\ install = "idle" /\ install' = "updating"
         /\ UNCHANGED <<main,candidate,passed,tagged,published,downloaded,exitOk>>
Fetch == /\ install = "updating" /\ downloaded' = TRUE
         /\ UNCHANGED <<main,candidate,passed,tagged,published,install,exitOk>>
Complete == /\ install = "updating" /\ exitOk' \in BOOLEAN
            /\ install' = IF IgnoreFailure \/ (exitOk' /\ downloaded) THEN "done" ELSE "failed"
            /\ UNCHANGED <<main,candidate,passed,tagged,published,downloaded>>
Restart == UNCHANGED vars
Next == Push \/ Bump \/ Green \/ Tag \/ Publish \/ Start \/ Fetch \/ Complete \/ Restart
Spec == Init /\ [][Next]_vars
ExactCommit == tagged # 0 => tagged = passed /\ tagged = candidate
Built == published => tagged # 0
Installed == install = "done" => downloaded /\ exitOk /\ published
=============================================================================
