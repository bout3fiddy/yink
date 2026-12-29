----------------------------- MODULE Asleep -----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS OverCap, SkipDiskScan, SkipCloseSweep, SkipRetireSweep, CapRetireSweep,
          SkipHandoffSweep, IgnoreOwnerOnSweep, WipeNewOwner,
          RetireWaking, RetireClaimedEarly, DropLostOnRequest, KeepLostWhenKept,
          SkipRestartDispatch, SkipRefill, RetireWhileFull, SkipInvalidSweep,
          DisplaceOnRestart, SkipCloseWake, CountHeldListener, SkipRetireDispatch,
          ResetExpiredOnChurn, KeepListeningOnOpen, WakeHeldSleeper,
          SkipJournalRetry, RetireBeforeRetry
VARIABLES member, socket, host, disk, tracked, expired, pending_sweep, retired_waking,
          queued, refused, listeners_full, invalid_disk, invalid_pending,
          displaced_on_restart, journal_retry,
          handoff, displaced_sock, displaced_host, displaced_disk, displaced_pending, wiped_live
vars == <<member, socket, host, disk, tracked, expired, pending_sweep, retired_waking,
          queued, refused, listeners_full, invalid_disk, invalid_pending,
          displaced_on_restart, journal_retry,
          handoff, displaced_sock, displaced_host, displaced_disk, displaced_pending, wiped_live>>
displaced_vars == <<handoff, displaced_sock, displaced_host, displaced_disk, displaced_pending,
                    wiped_live>>
invalid_vars == <<invalid_disk, invalid_pending, displaced_on_restart>>

Members == {1, 2}
Cap == 1

TrackedCount == Cardinality({ m \in Members : tracked[m] # "none" })

Waiting(m, tr, mem, sock, dsk, ref) ==
    mem[m] = "present" /\ sock[m] = "none" /\ dsk[m] /\ tr[m] = "none" /\ ref[m]

Refill(tr, mem, sock, dsk, q, ref) ==
    IF SkipRefill \/ Cardinality({ m \in Members : tr[m] # "none" }) >= Cap THEN tr
    ELSE LET ready == { m \in Members : Waiting(m, tr, mem, sock, dsk, ref) }
         IN IF ready = {} THEN tr
            ELSE LET pick == CHOOSE m \in ready : TRUE
                 IN [tr EXCEPT ![pick] = IF q[pick] THEN "waking" ELSE "sleeping"]

Init ==
    /\ member = [m \in Members |-> "present"]
    /\ socket = [m \in Members |-> "none"]
    /\ host = [m \in Members |-> "none"]
    /\ disk = [m \in Members |-> FALSE]
    /\ tracked = [m \in Members |-> "none"]
    /\ expired = [m \in Members |-> "none"]
    /\ pending_sweep = [m \in Members |-> FALSE]
    /\ retired_waking = FALSE
    /\ queued = [m \in Members |-> FALSE]
    /\ refused = [m \in Members |-> FALSE]
    /\ listeners_full = FALSE
    /\ invalid_disk = FALSE
    /\ invalid_pending = FALSE
    /\ displaced_on_restart = FALSE
    /\ journal_retry = "none"
    /\ handoff = FALSE
    /\ displaced_sock = "none"
    /\ displaced_host = "none"
    /\ displaced_disk = FALSE
    /\ displaced_pending = FALSE
    /\ wiped_live = FALSE

HostConnect(m) ==
    /\ ~listeners_full
    /\ member[m] = "present"
    /\ socket[m] = "none"
    /\ host[m] \in {"none", "asleep", "retrying"}
    /\ LET next_sock == [socket EXCEPT ![m] = "open"]
           next_disk == [disk EXCEPT ![m] = FALSE]
           next_q == [queued EXCEPT ![m] = FALSE]
           base_ref == [refused EXCEPT ![m] = FALSE]
           base_tr == [tracked EXCEPT ![m] = "none"]
           next_tr == Refill(base_tr, member, next_sock, next_disk, next_q, base_ref)
       IN /\ socket' = next_sock
          /\ host' = [host EXCEPT ![m] = "awake"]
          /\ disk' = next_disk
          /\ queued' = next_q
          /\ tracked' = next_tr
          /\ refused' = [k \in Members |-> IF next_tr[k] # "none" THEN FALSE ELSE base_ref[k]]
          /\ expired' = [k \in Members |->
               IF next_tr[k] # tracked[k] THEN "none" ELSE expired[k]]
          /\ journal_retry' =
               IF journal_retry = "pending" /\ ~\E k \in Members : next_tr[k] = "sleeping"
               THEN "none" ELSE journal_retry
    /\ UNCHANGED <<member, pending_sweep, retired_waking, listeners_full, displaced_vars, invalid_vars>>

HostBeginSleep(m) ==
    /\ host[m] = "awake"
    /\ host' = [host EXCEPT ![m] = "sleeping"]
    /\ UNCHANGED <<member, socket, disk, tracked, expired, pending_sweep, retired_waking,
                   queued, refused, listeners_full, journal_retry, displaced_vars, invalid_vars>>

HostWriteSleep(m) ==
    /\ host[m] = "sleeping"
    /\ host' = [host EXCEPT ![m] = "asleep"]
    /\ disk' = [disk EXCEPT ![m] = TRUE]
    /\ pending_sweep' = [pending_sweep EXCEPT ![m] =
        IF member[m] = "removed" /\ socket[m] = "none" THEN TRUE ELSE @]
    /\ UNCHANGED <<member, socket, tracked, expired, retired_waking, queued, refused,
                   listeners_full, journal_retry, displaced_vars, invalid_vars>>

HostClaimLost(m) ==
    /\ member[m] = "present"
    /\ socket[m] = "none"
    /\ tracked[m] = "waking"
    /\ disk[m]
    /\ disk' = [disk EXCEPT ![m] = FALSE]
    /\ host' = [host EXCEPT ![m] = "lost"]
    /\ UNCHANGED <<member, socket, tracked, expired, pending_sweep, retired_waking,
                   queued, refused, listeners_full, journal_retry, displaced_vars, invalid_vars>>

HostClaimRetrying(m) ==
    /\ listeners_full
    /\ member[m] = "present"
    /\ socket[m] = "none"
    /\ tracked[m] = "waking"
    /\ disk[m]
    /\ disk' = [disk EXCEPT ![m] = FALSE]
    /\ host' = [host EXCEPT ![m] = "retrying"]
    /\ expired' = [expired EXCEPT ![m] = "none"]
    /\ UNCHANGED <<member, socket, tracked, pending_sweep, retired_waking,
                   queued, refused, listeners_full, journal_retry, displaced_vars, invalid_vars>>

ToggleListenersFull ==
    /\ listeners_full' = ~listeners_full
    /\ expired' =
         IF listeners_full /\ ~RetireWhileFull THEN
           [m \in Members |->
             IF tracked[m] = "waking" /\ ~disk[m] /\
                (expired[m] = "full" \/ (ResetExpiredOnChurn /\ expired[m] = "open"))
             THEN "none" ELSE expired[m]]
         ELSE expired
    /\ UNCHANGED <<member, socket, host, disk, tracked, pending_sweep, retired_waking,
                   queued, refused, journal_retry, displaced_vars, invalid_vars>>

HostClaimSleeping(m) ==
    /\ member[m] = "present"
    /\ socket[m] = "none"
    /\ tracked[m] = "sleeping"
    /\ disk[m]
    /\ disk' = [disk EXCEPT ![m] = FALSE]
    /\ UNCHANGED <<member, socket, host, tracked, expired, pending_sweep, retired_waking,
                   queued, refused, listeners_full, journal_retry, displaced_vars, invalid_vars>>

SocketClose(m) ==
    /\ socket[m] \in {"open", "detached"}
    /\ socket' = [socket EXCEPT ![m] = "none"]
    /\ IF socket[m] = "open" THEN
         /\ IF member[m] = "present" /\ disk[m] /\ (OverCap \/ TrackedCount < Cap) THEN
              /\ tracked' = [tracked EXCEPT ![m] =
                   IF ~SkipCloseWake /\ queued[m] THEN "waking" ELSE "sleeping"]
              /\ refused' = [refused EXCEPT ![m] = FALSE]
            ELSE IF member[m] = "present" /\ disk[m] /\ tracked[m] = "none" THEN
              /\ UNCHANGED tracked
              /\ refused' = [refused EXCEPT ![m] = TRUE]
            ELSE
              /\ UNCHANGED <<tracked, refused>>
         /\ UNCHANGED disk
       ELSE
         /\ UNCHANGED <<tracked, refused>>
         /\ IF ~SkipCloseSweep /\ member[m] = "removed" THEN
              disk' = [disk EXCEPT ![m] = FALSE]
            ELSE UNCHANGED disk
    /\ UNCHANGED <<member, host, expired, pending_sweep, retired_waking, queued, listeners_full,
                   journal_retry, displaced_vars, invalid_vars>>

RequestWhileSleeping(m) ==
    /\ member[m] = "present"
    /\ socket[m] = "open"
    /\ host[m] \in {"sleeping", "asleep"}
    /\ ~queued[m]
    /\ queued' = [queued EXCEPT ![m] = TRUE]
    /\ UNCHANGED <<member, socket, host, disk, tracked, expired, pending_sweep, retired_waking,
                   refused, listeners_full, journal_retry, displaced_vars, invalid_vars>>

RemoveMember(m) ==
    /\ member[m] = "present"
    /\ LET next_mem == [member EXCEPT ![m] = "removed"]
           next_sock == [socket EXCEPT ![m] = IF @ = "open" THEN "detached" ELSE @]
           next_q == [queued EXCEPT ![m] = FALSE]
           next_disk == [disk EXCEPT ![m] =
               IF tracked[m] # "none" \/ ~SkipDiskScan THEN FALSE ELSE @]
           base_ref == [refused EXCEPT ![m] = FALSE]
           base_tr == [tracked EXCEPT ![m] = "none"]
           next_tr == Refill(base_tr, next_mem, next_sock, next_disk, next_q, base_ref)
       IN /\ member' = next_mem
          /\ socket' = next_sock
          /\ queued' = next_q
          /\ disk' = next_disk
          /\ tracked' = next_tr
          /\ refused' = [k \in Members |-> IF next_tr[k] # "none" THEN FALSE ELSE base_ref[k]]
          /\ expired' = [k \in Members |->
               IF next_tr[k] # tracked[k] THEN "none" ELSE expired[k]]
          /\ journal_retry' =
               IF journal_retry = "pending" /\ ~\E k \in Members : next_tr[k] = "sleeping"
               THEN "none" ELSE journal_retry
    /\ UNCHANGED <<host, pending_sweep, retired_waking, listeners_full, displaced_vars, invalid_vars>>

Handoff ==
    /\ ~handoff
    /\ member[1] = "present"
    /\ (socket[1] = "open" \/ disk[1] \/ tracked[1] # "none")
    /\ LET next_sock == [socket EXCEPT ![1] = "none"]
           next_disk == [disk EXCEPT ![1] = FALSE]
           next_q == [queued EXCEPT ![1] = FALSE]
           base_ref == [refused EXCEPT ![1] = FALSE]
           base_tr == [tracked EXCEPT ![1] = "none"]
           next_tr == Refill(base_tr, member, next_sock, next_disk, next_q, base_ref)
       IN /\ handoff' = TRUE
          /\ displaced_sock' = IF socket[1] = "open" THEN "detached" ELSE "none"
          /\ displaced_host' = IF host[1] = "sleeping" THEN "sleeping" ELSE "none"
          /\ displaced_disk' = IF SkipHandoffSweep /\ disk[1] THEN TRUE ELSE FALSE
          /\ displaced_pending' = FALSE
          /\ socket' = next_sock
          /\ host' = [host EXCEPT ![1] = "none"]
          /\ disk' = next_disk
          /\ queued' = next_q
          /\ tracked' = next_tr
          /\ refused' = [k \in Members |-> IF next_tr[k] # "none" THEN FALSE ELSE base_ref[k]]
          /\ expired' = [k \in Members |->
               IF next_tr[k] # tracked[k] THEN "none" ELSE expired[k]]
          /\ journal_retry' =
               IF journal_retry = "pending" /\ ~\E k \in Members : next_tr[k] = "sleeping"
               THEN "none" ELSE journal_retry
    /\ UNCHANGED <<member, pending_sweep, retired_waking, listeners_full, wiped_live, invalid_vars>>

DisplacedWriteSleep ==
    /\ displaced_host = "sleeping"
    /\ displaced_host' = "asleep"
    /\ displaced_disk' = TRUE
    /\ displaced_pending' = IF displaced_sock = "none" THEN TRUE ELSE displaced_pending
    /\ UNCHANGED <<member, socket, host, disk, tracked, expired, pending_sweep, retired_waking,
                   queued, refused, listeners_full, journal_retry, handoff, displaced_sock,
                   wiped_live, invalid_vars>>

DisplacedClose ==
    /\ displaced_sock = "detached"
    /\ displaced_sock' = "none"
    /\ displaced_disk' = IF IgnoreOwnerOnSweep THEN displaced_disk ELSE FALSE
    /\ IF WipeNewOwner /\ (disk[1] \/ tracked[1] # "none") THEN
         /\ disk' = [disk EXCEPT ![1] = FALSE]
         /\ tracked' = [tracked EXCEPT ![1] = "none"]
         /\ expired' = [expired EXCEPT ![1] = "none"]
         /\ wiped_live' = TRUE
       ELSE
         /\ UNCHANGED <<disk, tracked, expired, wiped_live>>
    /\ UNCHANGED <<member, socket, host, pending_sweep, retired_waking, queued, refused,
                   listeners_full, journal_retry, handoff, displaced_host, displaced_pending,
                   invalid_vars>>

Wake(m) ==
    /\ member[m] = "present"
    /\ tracked[m] = "sleeping"
    /\ tracked' = [tracked EXCEPT ![m] =
         IF (CountHeldListener /\ \E k \in Members \ {m} : socket[k] = "open") \/
            (WakeHeldSleeper /\ \E k \in Members \ {m} : member[k] = "present" /\ disk[k])
         THEN "sleeping" ELSE "waking"]
    /\ expired' = [expired EXCEPT ![m] = "none"]
    /\ queued' = [queued EXCEPT ![m] = TRUE]
    /\ journal_retry' = IF journal_retry = "pending" THEN "none" ELSE journal_retry
    /\ UNCHANGED <<member, socket, host, disk, pending_sweep, retired_waking, refused,
                   listeners_full, displaced_vars, invalid_vars>>

WakeExpire(m) ==
    /\ tracked[m] = "waking"
    /\ expired[m] = "none"
    /\ (host[m] # "retrying" \/ listeners_full)
    /\ expired' = [expired EXCEPT ![m] =
         IF ~disk[m] /\ ~listeners_full THEN "open" ELSE "full"]
    /\ UNCHANGED <<member, socket, host, disk, tracked, pending_sweep, retired_waking,
                   queued, refused, listeners_full, journal_retry, displaced_vars, invalid_vars>>

RequestAfterLost(m) ==
    /\ member[m] = "present"
    /\ socket[m] = "none"
    /\ tracked[m] = "waking"
    /\ expired[m] # "none"
    /\ ~disk[m]
    /\ IF listeners_full /\ ~RetireWhileFull THEN
         /\ expired' = [expired EXCEPT ![m] =
              IF expired[m] = "open" /\ ~ResetExpiredOnChurn THEN "open" ELSE "none"]
         /\ UNCHANGED <<member, tracked, queued, refused, retired_waking>>
       ELSE
         /\ \E kept \in BOOLEAN :
              LET next_mem == [member EXCEPT ![m] =
                    IF DropLostOnRequest \/ (KeepLostWhenKept /\ kept) THEN @ ELSE "removed"]
                  next_q == [queued EXCEPT ![m] =
                    IF DropLostOnRequest \/ (KeepLostWhenKept /\ kept) THEN @ ELSE FALSE]
                  base_ref == [refused EXCEPT ![m] = FALSE]
                  base_tr == [tracked EXCEPT ![m] = "none"]
                  next_tr == Refill(base_tr, next_mem, socket, disk, next_q, base_ref)
              IN /\ member' = next_mem
                 /\ queued' = next_q
                 /\ tracked' = next_tr
                 /\ refused' = [k \in Members |->
                      IF next_tr[k] # "none" THEN FALSE ELSE base_ref[k]]
                 /\ expired' = [k \in Members |->
                      IF next_tr[k] # tracked[k] THEN "none" ELSE expired[k]]
                 /\ retired_waking' =
                      (retired_waking \/ (next_mem[m] = "removed" /\ host[m] = "retrying"))
    /\ UNCHANGED <<socket, host, disk, pending_sweep, listeners_full, journal_retry,
                   displaced_vars, invalid_vars>>

RequestClaimed(m) ==
    /\ member[m] = "present"
    /\ socket[m] = "none"
    /\ tracked[m] = "sleeping"
    /\ ~disk[m]
    /\ IF RetireClaimedEarly THEN
         /\ member' = [member EXCEPT ![m] = "removed"]
         /\ tracked' = [tracked EXCEPT ![m] = "none"]
         /\ expired' = [expired EXCEPT ![m] = "none"]
         /\ retired_waking' = TRUE
       ELSE
         /\ tracked' = [tracked EXCEPT ![m] = "waking"]
         /\ expired' = [expired EXCEPT ![m] = "none"]
         /\ UNCHANGED <<member, retired_waking>>
    /\ UNCHANGED <<socket, host, disk, pending_sweep, queued, refused, listeners_full,
                   journal_retry, displaced_vars, invalid_vars>>

CorruptSleep ==
    /\ ~invalid_disk
    /\ invalid_disk' = TRUE
    /\ invalid_pending' = TRUE
    /\ UNCHANGED <<member, socket, host, disk, tracked, expired, pending_sweep, retired_waking,
                   queued, refused, listeners_full, journal_retry, displaced_on_restart,
                   displaced_vars>>

JournalReadFail ==
    /\ journal_retry = "none"
    /\ \E m \in Members :
         member[m] = "present" /\ tracked[m] = "sleeping" /\ socket[m] = "none" /\ disk[m]
    /\ journal_retry' = "pending"
    /\ UNCHANGED <<member, socket, host, disk, tracked, expired, pending_sweep, retired_waking,
                   queued, refused, listeners_full, displaced_vars, invalid_vars>>

ServerRestart ==
    /\ \A m \in Members : socket[m] # "detached" /\ host[m] \notin {"lost", "retrying"}
    /\ displaced_sock = "none"
    /\ LET LiveDisk == { m \in Members :
             member[m] = "present" /\ disk[m] /\ (KeepListeningOnOpen \/ socket[m] = "none") }
           KeptDisk == { m \in LiveDisk : ~refused[m] }
           RefusedDisk == { m \in LiveDisk : refused[m] }
           Limit == IF Cardinality(LiveDisk) <= Cap THEN Cardinality(LiveDisk) ELSE Cap
           ChosenSets ==
             IF DisplaceOnRestart \/ Cardinality(KeptDisk) = 0 THEN
               { S \in SUBSET LiveDisk : Cardinality(S) = Limit }
             ELSE IF Cardinality(KeptDisk) >= Cap THEN
               { S \in SUBSET KeptDisk : Cardinality(S) = Cap }
             ELSE
               { KeptDisk \cup R : R \in { Q \in SUBSET RefusedDisk :
                   Cardinality(KeptDisk) + Cardinality(Q) = Limit } }
       IN \E chosen \in ChosenSets :
            /\ tracked' = [m \in Members |->
                 IF m \in chosen
                 THEN IF ~SkipRestartDispatch /\ queued[m] THEN "waking" ELSE "sleeping"
                 ELSE "none"]
            /\ refused' = [m \in Members |-> (m \in LiveDisk /\ m \notin chosen)]
            /\ expired' = [m \in Members |-> "none"]
            /\ disk' = [m \in Members |->
                 IF member[m] = "removed" THEN FALSE ELSE disk[m]]
            /\ pending_sweep' = [m \in Members |-> FALSE]
            /\ displaced_disk' = FALSE
            /\ displaced_pending' = FALSE
            /\ invalid_disk' = IF SkipInvalidSweep THEN invalid_disk ELSE FALSE
            /\ invalid_pending' = FALSE
            /\ displaced_on_restart' =
                 (displaced_on_restart \/
                   (\E m \in KeptDisk : m \notin chosen /\ \E r \in RefusedDisk : r \in chosen))
            /\ journal_retry' = IF journal_retry = "pending" THEN "none" ELSE journal_retry
            /\ UNCHANGED <<member, socket, host, queued, retired_waking, listeners_full,
                           handoff, displaced_sock, displaced_host, wiped_live>>

RetireTick ==
    \E kept \in BOOLEAN :
      LET ClaimedSleeping(m) == tracked[m] = "sleeping" /\ ~disk[m]
          RetryWake(m) == ~SkipJournalRetry /\ journal_retry = "pending" /\
                          tracked[m] = "sleeping" /\ socket[m] = "none" /\ disk[m]
          BlockedFull(m) == tracked[m] = "waking" /\ ~disk[m] /\ listeners_full /\ ~RetireWhileFull
          Lost(m) == tracked[m] = "waking" /\ expired[m] # "none" /\ ~disk[m] /\ ~BlockedFull(m)
          Retirable(m) ==
              /\ ~BlockedFull(m)
              /\ (RetireBeforeRetry \/ ~RetryWake(m))
              /\ ( \/ (Lost(m) /\ ~(KeepLostWhenKept /\ kept))
                   \/ (~kept /\ (
                        \/ (tracked[m] = "sleeping" /\ (disk[m] \/ RetireClaimedEarly))
                        \/ (tracked[m] = "waking" /\ (expired[m] # "none" \/ RetireWaking)))))
          ForgetLost(m) == Lost(m) /\ ~Retirable(m)
          BadRetire == \E m \in Members :
              Retirable(m) /\
                ((tracked[m] = "waking" /\ expired[m] = "none") \/ ClaimedSleeping(m) \/
                 host[m] = "retrying" \/ RetryWake(m))
          HiddenByCap(m) ==
              CapRetireSweep /\ Cardinality({ k \in Members \ {m} : disk[k] }) >= Cap
          HiddenDisplaced ==
              CapRetireSweep /\ Cardinality({ k \in Members : disk[k] }) >= Cap
          next_mem == [m \in Members |-> IF Retirable(m) THEN "removed" ELSE member[m]]
          next_sock == [m \in Members |->
              IF Retirable(m) /\ socket[m] = "open" THEN "detached" ELSE socket[m]]
          base_tr == [m \in Members |->
              IF Retirable(m) \/ ForgetLost(m) THEN "none"
              ELSE IF ClaimedSleeping(m) \/ RetryWake(m) THEN "waking"
              ELSE tracked[m]]
          next_disk == [m \in Members |->
              IF Retirable(m) \/ (~SkipRetireSweep /\ member[m] = "removed" /\ ~HiddenByCap(m))
              THEN FALSE
              ELSE disk[m]]
          OpenHandover == \E m \in Members : (Retirable(m) \/ ForgetLost(m)) /\ queued[m]
          plain_q == [m \in Members |-> IF Retirable(m) THEN FALSE ELSE queued[m]]
          next_q == [m \in Members |->
              IF Retirable(m) THEN FALSE
              ELSE IF OpenHandover /\ next_mem[m] = "present" /\ next_sock[m] = "none" /\ next_disk[m]
              THEN TRUE ELSE queued[m]]
          base_ref == [m \in Members |-> IF Retirable(m) THEN FALSE ELSE refused[m]]
          refill_q == IF SkipRetireDispatch THEN plain_q ELSE next_q
          refilled_tr == Refill(base_tr, next_mem, next_sock, next_disk, refill_q, base_ref)
          next_tr == [m \in Members |->
              IF ~SkipRetireDispatch /\ next_q[m] /\ refilled_tr[m] = "sleeping" /\ next_sock[m] = "none"
              THEN "waking" ELSE refilled_tr[m]]
      IN /\ member' = next_mem
         /\ socket' = next_sock
         /\ tracked' = next_tr
         /\ refused' = [m \in Members |-> IF next_tr[m] # "none" THEN FALSE ELSE base_ref[m]]
         /\ expired' = [m \in Members |->
              IF Retirable(m) \/ ForgetLost(m) \/ ClaimedSleeping(m) \/ RetryWake(m) \/
                 next_tr[m] # base_tr[m]
              THEN "none"
              ELSE IF BlockedFull(m) /\ (expired[m] # "open" \/ ResetExpiredOnChurn)
              THEN "none"
              ELSE expired[m]]
         /\ disk' = next_disk
         /\ pending_sweep' = [m \in Members |-> FALSE]
         /\ retired_waking' = (retired_waking \/ BadRetire)
         /\ queued' = next_q
         /\ displaced_disk' =
              IF ~SkipRetireSweep /\ ~IgnoreOwnerOnSweep /\ ~HiddenDisplaced THEN FALSE
              ELSE displaced_disk
         /\ displaced_pending' = FALSE
         /\ invalid_disk' = IF ~SkipInvalidSweep /\ ~HiddenDisplaced THEN FALSE ELSE invalid_disk
         /\ invalid_pending' = FALSE
         /\ journal_retry' =
              IF journal_retry = "pending" THEN
                IF SkipJournalRetry /\ \E m \in Members :
                     member[m] = "present" /\ tracked[m] = "sleeping" /\ socket[m] = "none" /\ disk[m]
                THEN "stranded"
                ELSE "none"
              ELSE journal_retry
         /\ UNCHANGED <<host, listeners_full, displaced_on_restart,
                        handoff, displaced_sock, displaced_host, wiped_live>>

Next ==
    \/ \E m \in Members :
        \/ HostConnect(m)
        \/ HostBeginSleep(m)
        \/ HostWriteSleep(m)
        \/ HostClaimLost(m)
        \/ HostClaimRetrying(m)
        \/ HostClaimSleeping(m)
        \/ SocketClose(m)
        \/ RequestWhileSleeping(m)
        \/ RemoveMember(m)
        \/ Wake(m)
        \/ WakeExpire(m)
        \/ RequestAfterLost(m)
        \/ RequestClaimed(m)
    \/ ToggleListenersFull
    \/ CorruptSleep
    \/ JournalReadFail
    \/ Handoff
    \/ DisplacedWriteSleep
    \/ DisplacedClose
    \/ ServerRestart
    \/ RetireTick

Spec == Init /\ [][Next]_vars

Bounded == TrackedCount <= Cap
TrackedPresent == \A m \in Members : tracked[m] # "none" => member[m] = "present"
TrackedAsleep == \A m \in Members : tracked[m] # "none" => socket[m] = "none"
RemovedClean ==
    /\ \A m \in Members :
        (member[m] = "removed" /\ socket[m] = "none" /\ ~pending_sweep[m]) => ~disk[m]
    /\ (displaced_sock = "none" /\ ~displaced_pending) => ~displaced_disk
    /\ ~invalid_pending => ~invalid_disk
KeepWaking == ~retired_waking
NoStrandedLost == \A m \in Members : host[m] = "lost" => (member[m] = "removed" \/ tracked[m] = "waking")
ReplacementKept == ~wiped_live
QueuedWoken == \A m \in Members : (queued[m] /\ tracked[m] # "none" /\ socket[m] = "none") => tracked[m] = "waking"
CapacityUsed ==
    TrackedCount < Cap => ~\E m \in Members : Waiting(m, tracked, member, socket, disk, refused)
RestartPreservesTracked == ~displaced_on_restart
JournalRetried == journal_retry # "stranded"
NoChurnReset ==
    [][\A m \in Members :
        (expired[m] = "open" /\ tracked[m] = "waking" /\ ~disk[m]) =>
        (expired'[m] = "open" \/ tracked'[m] = "none")]_vars
=============================================================================
