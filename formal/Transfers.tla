----------------------------- MODULE Transfers -----------------------------
EXTENDS FiniteSets
\* The old board slot can hold two independent parts. Each goes to a
\* different chat. Local storage can refuse either copy or the final cleanup.
CONSTANTS ClearOnError, IgnoreBusy, LoseOther
VARIABLES source, saved, copied, busy, overwritten
vars == <<source,saved,copied,busy,overwritten>>
Parts == {"words","request"}
Init == /\ source = Parts /\ saved = {} /\ copied = {}
        /\ busy \in SUBSET Parts /\ overwritten = FALSE
Copy(p) ==
    /\ p \in source \ copied /\ (p \notin busy \/ IgnoreBusy)
    /\ \E ok \in BOOLEAN :
        /\ saved' = IF ok THEN saved \cup {p} ELSE saved
        /\ copied' = IF ok \/ ClearOnError THEN copied \cup {p} ELSE copied
        /\ overwritten' = (overwritten \/ (ok /\ p \in busy))
    /\ UNCHANGED <<source,busy>>
Clean == /\ copied # {} /\ source' = IF LoseOther THEN {} ELSE source \ copied
         /\ copied' = {} /\ UNCHANGED <<saved,busy,overwritten>>
Restart == /\ copied' = {} /\ UNCHANGED <<source,saved,busy,overwritten>>
Free == /\ busy' = {} /\ UNCHANGED <<source,saved,copied,overwritten>>
Next == Clean \/ Free \/ Restart \/ \E p \in Parts : Copy(p)
Spec == Init /\ [][Next]_vars
Kept == source \cup saved = Parts
Quiet == ~overwritten
StoredFirst == [][source' # source => source \ source' \subseteq saved]_vars
=============================================================================
