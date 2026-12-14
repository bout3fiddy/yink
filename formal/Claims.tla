------------------------------ MODULE Claims ------------------------------
EXTENDS Naturals, FiniteSets
\* Two independent ordinary requests. A board either has a single owner
\* replaced by handoff, or two members, one of whom can be removed.
CONSTANTS Managed, DropReplay, CutAll, AllowStale
VARIABLES log, live, seen, sending, inspected, pending, reviewed, stale
vars == <<log, live, seen, sending, inspected, pending, reviewed, stale>>
Agents == {1, 2}
Ids == {1, 2}
Fresh == [phase |-> "fresh", lane |-> 0]
Open(r) == r.phase \in {"exposed", "received", "working"}
Exposed == {i \in Ids : Open(log[i])}
Init ==
  /\ log = [i \in Ids |-> Fresh]
  /\ live = IF Managed THEN Agents ELSE {1}
  /\ seen = [i \in Ids |-> {}]
  /\ sending = 0 /\ inspected = "none" /\ pending = {} /\ reviewed = {}
  /\ stale = FALSE

\* The digest, change count, listener activity and incarnation are abstracted
\* by inspected. Any journal write invalidates an outstanding inspection.
Dirty == inspected' = IF inspected = "none" THEN "none" ELSE "old"
Expose(i, a) ==
  /\ log[i] = Fresh /\ a \in live
  /\ log' = [log EXCEPT ![i] = [phase |-> "exposed", lane |-> a]]
  /\ sending' = i /\ Dirty
  /\ UNCHANGED <<live, seen, pending, reviewed, stale>>

\* Only a definite first drop may undo exposure. A throw or crash before
\* knowing the outcome, and a backpressured send, all keep the claim.
FinishSend ==
  /\ sending # 0 /\ sending' = 0
  /\ \/ /\ log' = [log EXCEPT ![sending] = Fresh] /\ UNCHANGED seen
     \/ /\ UNCHANGED log
        /\ seen' = [seen EXCEPT ![sending] = @ \cup {log[sending].lane}]
  /\ UNCHANGED <<live, inspected, pending, reviewed, stale>>

\* A dropped reconnect frame does not establish that the first send failed.
Reconnect(i) ==
  /\ i \in Exposed
  /\ log' = IF DropReplay THEN [log EXCEPT ![i] = Fresh] ELSE log
  /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale>>

Ack(i, a) ==
  /\ a \in live /\ log[i].lane = a /\ i \in Exposed
  /\ LET p == log[i].phase
         choices == CASE p = "exposed" -> {"received"}
                      [] p = "received" -> {"working", "answered"}
                      [] OTHER -> {"answered"}
     IN \E next \in choices : log' = [log EXCEPT ![i].phase = next]
  /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale>>

Inspect ==
  /\ ~Managed /\ live = {1} /\ inspected' = "valid" /\ reviewed' = Exposed
  /\ UNCHANGED <<log, live, seen, sending, pending, stale>>

\* Membership removal and takeover cannot be mixed in the real registry.
\* A change commits before its journal effect. No delivery until recovery.
Commit(a) ==
  /\ a \in live
  /\ IF Managed THEN /\ live = Agents /\ live' = live \ {a}
                     /\ pending' = {i \in Exposed : log[i].lane = a}
                     /\ UNCHANGED stale
                ELSE /\ live = {1} /\ live' = {2}
                     /\ inspected = "valid" \/ (AllowStale /\ inspected = "old")
                     /\ pending' = Exposed /\ stale' = (inspected # "valid")
  /\ inspected' = "none"
  /\ UNCHANGED <<log, seen, sending, reviewed>>

Recover ==
  /\ pending # {}
  /\ log' = [i \in Ids |-> IF i \in pending \/ CutAll
                         THEN [log[i] EXCEPT !.phase = "interrupted"] ELSE log[i]]
  /\ pending' = {}
  /\ UNCHANGED <<live, seen, sending, inspected, reviewed, stale>>

\* A restart after a registry commit still owes the same interruptions.
\* Repeated replay of a handoff is explored separately in Requests.
Restart ==
  /\ Dirty /\ UNCHANGED <<log, live, seen, sending, pending, reviewed, stale>>
Next ==
  \/ FinishSend
  \/ /\ sending = 0
     /\ \/ Restart \/ Recover
        \/ /\ pending = {}
           /\ \/ Inspect
              \/ \E a \in Agents : Commit(a)
              \/ \E i \in Ids : Reconnect(i) \/ (\E a \in Agents : Expose(i, a) \/ Ack(i, a))
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover)

Ownership == \A i \in Ids :
    /\ seen[i] \subseteq {log[i].lane}
    /\ (i \in Exposed /\ i \notin pending => log[i].lane \in live)
Confirmed == /\ ~stale /\ (~Managed /\ pending # {} => pending = reviewed)
OnlyTarget == \A i \in Ids :
    log[i].phase = "interrupted" => log[i].lane \in Agents \ live
Stable == [][\A i \in Ids : log[i].phase \in {"interrupted", "answered"} =>
                                 log'[i] = log[i]]_vars
Completes == \A i \in Ids : (i \in pending) ~> (log[i].phase = "interrupted")
=============================================================================
