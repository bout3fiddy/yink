----------------------------- MODULE WorkspaceStore -----------------------------
EXTENDS Naturals
\* A deleted board shared by the registry, Follow, and Home. Each file has
\* its own rename point. Warming the caches is optional, even on first boot.
CONSTANTS SkipCold, PublishFirst, ForgetPending, DropUserWork
VARIABLES registry, disk, cache, ack, warm, kept
vars == <<registry, disk, cache, ack, warm, kept>>
Stores == {"drafts", "suggestions"}
Empty == [s \in Stores |-> FALSE]
Init == /\ registry = "live" /\ disk = Empty /\ cache = disk
        /\ ack = Empty /\ warm = {} /\ kept = FALSE
Save(s) == /\ registry = "live"
           /\ \E ok \in BOOLEAN :
                /\ disk' = IF ok THEN [disk EXCEPT ![s] = TRUE] ELSE disk
                /\ cache' = IF ok \/ PublishFirst THEN [cache EXCEPT ![s] = TRUE] ELSE cache
                /\ ack' = cache'
           /\ warm' = warm \cup {s}
           /\ UNCHANGED <<registry, kept>>
Keep == /\ registry = "live" /\ disk["suggestions"]
        /\ disk' = [disk EXCEPT !["suggestions"] = FALSE]
        /\ cache' = disk' /\ ack' = disk' /\ kept' = TRUE
        /\ warm' = warm \cup {"suggestions"} /\ UNCHANGED registry
Delete == /\ registry = "live" /\ registry' = "pending"
          /\ UNCHANGED <<disk, cache, warm, ack, kept>>
Prune(s) == /\ registry = "pending" /\ disk[s]
            /\ disk' = IF SkipCold /\ s \notin warm THEN disk ELSE [disk EXCEPT ![s] = FALSE]
            /\ cache' = disk'
            /\ registry' = IF SkipCold /\ s \notin warm THEN "gone" ELSE registry
            /\ kept' = (kept /\ ~DropUserWork)
            /\ UNCHANGED <<ack, warm>>
Finish == /\ registry = "pending" /\ (disk = Empty \/ ForgetPending)
          /\ registry' = "gone" /\ UNCHANGED <<disk, cache, warm, ack, kept>>
Restart == /\ warm' = {} /\ cache' = disk
           /\ UNCHANGED <<registry, disk, ack, kept>>
Recover == Finish \/ \E s \in Stores : Prune(s)
Next == Restart \/ Delete \/ Keep \/ Recover \/ \E s \in Stores : Save(s)
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover)

Durable == registry = "live" => disk = ack /\ cache = disk
Clean == registry = "gone" => disk = Empty /\ cache = Empty
UserWork == [][kept => kept']_vars
Completes == (registry = "pending") ~> (registry = "gone")
=============================================================================
