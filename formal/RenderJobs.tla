----------------------------- MODULE RenderJobs -----------------------------
EXTENDS Naturals
\* Two pages, one export lane. Changing the requested page, content or
\* visibility while rendering invalidates the job even before completion.
CONSTANTS ByPage, AfterClose, Parallel, WaitForExport
VARIABLES page, revision, owner, job, busy, rendered
vars == <<page,revision,owner,job,busy,rendered>>
Key == <<page,revision[page]>>
Init == /\ page = 1 /\ revision = <<1,1>> /\ owner = "live" /\ job = <<>>
        /\ busy = 0 /\ rendered = <<>>
Select ==
    /\ owner # "closed" /\ (~WaitForExport \/ busy = 0)
    /\ page' = 3-page /\ rendered' = <<>>
    /\ UNCHANGED <<revision,owner,job,busy>>
Edit ==
    /\ owner # "closed" /\ revision' = [revision EXCEPT ![page] = 3-@]
    /\ rendered' = <<>> /\ UNCHANGED <<page,owner,job,busy>>
Export ==
    /\ owner = "live" /\ (busy = 0 \/ Parallel) /\ busy < 2
    /\ job' = Key /\ busy' = busy + 1
    /\ UNCHANGED <<page,owner,revision,rendered>>
Finish ==
    /\ busy > 0 /\ busy' = 0 /\ job' = <<>>
    /\ rendered' = IF (owner = "live" \/ AfterClose)
                        /\ (job = Key \/ (ByPage /\ job[1] = page)) THEN job ELSE rendered
    /\ UNCHANGED <<page,owner,revision>>
Hide ==
    /\ owner = "live" /\ owner' \in {"private","closed"} /\ rendered' = <<>>
    /\ UNCHANGED <<page,revision,job,busy>>
Rest == /\ owner = "closed" /\ busy = 0 /\ UNCHANGED vars
Next == Select \/ Edit \/ Export \/ Finish \/ Hide \/ Rest
Spec == Init /\ [][Next]_vars /\ WF_vars(Finish)
Fresh == rendered \in {<<>>,Key}
Visible == owner # "live" => rendered = <<>>
Serial == busy <= 1
\* A foreground change never has to acquire the export lane. This checks
\* admission only. Browser measurements must also check scheduling delay.
Navigable == owner = "live" => ENABLED Select
Drains == (busy > 0) ~> (busy = 0)
=============================================================================
