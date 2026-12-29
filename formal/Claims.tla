------------------------------ MODULE Claims ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Ids, Managed, DropReplay, CutAll, AllowStale,
          DropOnEnd, DropOnRefusal, DropOnRestart, AnswerFirst, NeedAnchor,
          RerunUnknown, AskFirst, TakeOld,
          GoMax, ForgetCut, GoOnUnknown, GoForever
VARIABLES log, live, seen, sending, inspected, pending, reviewed, stale, retired,
          work, rec, made, runs, vendor, anchor, goes, owed
hosts == <<work, rec, made, runs, vendor, anchor, goes, owed>>
vars == <<log, live, seen, sending, inspected, pending, reviewed, stale, retired, hosts>>
Agents == {1, 2}
Hosted == Ids \cap {1, 2}
Fresh == [phase |-> "fresh", lane |-> 0]
Open(r) == r.phase \in {"exposed", "received", "working"}
Exposed == {i \in Ids : Open(log[i])}
Init ==
  /\ log = [i \in Ids |-> Fresh]
  /\ live = IF Managed THEN Agents ELSE {1}
  /\ seen = [i \in Ids |-> {}]
  /\ sending = 0 /\ inspected = "none" /\ pending = {} /\ reviewed = {}
  /\ stale = FALSE /\ retired = {}
  /\ work = [i \in Ids |-> "none"] /\ rec = [i \in Ids |-> "none"]
  /\ made = [i \in Ids |-> FALSE] /\ runs = [i \in Ids |-> 0]
  /\ vendor = [i \in Ids |-> "none"] /\ anchor = [i \in Ids |-> i]
  /\ goes = [i \in Ids |-> 0] /\ owed = [i \in Ids |-> FALSE]

Dirty == inspected' = IF inspected = "none" THEN "none" ELSE "old"
Wrote == IF log' = log THEN UNCHANGED inspected ELSE Dirty
Expose(i, a) ==
  /\ log[i] = Fresh /\ a \in live
  /\ log' = [log EXCEPT ![i] = [phase |-> "exposed", lane |-> a]]
  /\ sending' = i /\ Dirty
  /\ UNCHANGED <<live, seen, pending, reviewed, stale, retired, hosts>>

FinishSend ==
  /\ sending # 0 /\ sending' = 0
  /\ \/ /\ log' = [log EXCEPT ![sending] = Fresh] /\ UNCHANGED seen
     \/ /\ UNCHANGED log
        /\ seen' = [seen EXCEPT ![sending] = @ \cup {log[sending].lane}]
  /\ UNCHANGED <<live, inspected, pending, reviewed, stale, retired, hosts>>

Reconnect(i) ==
  /\ i \in Exposed
  /\ log' = IF DropReplay THEN [log EXCEPT ![i] = Fresh] ELSE log
  /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired, hosts>>

Ack(i, a) ==
  /\ a \in live /\ log[i].lane = a /\ i \in Exposed
  /\ LET p == log[i].phase
         choices == CASE p = "exposed" -> {"received"}
                      [] p = "received" -> {"working", "answered"}
                      [] OTHER -> {"answered"}
     IN \E next \in choices : log' = [log EXCEPT ![i].phase = next]
  /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired, hosts>>

Unknown(i) == rec[i] = "begun" \/ (rec[i] = "none" /\ log[i].phase = "working")
Doing(i) ==
  CASE work[i] # "none" -> "hold"
    [] rec[i] = "answer" -> "answer"
    [] rec[i] = "cut" /\ vendor[i] = "done" -> "recall"
    [] rec[i] = "cut" \/ (Unknown(i) /\ GoOnUnknown /\ goes[i] < GoMax) -> "go"
    [] Unknown(i) /\ RerunUnknown -> "run"
    [] Unknown(i) /\ vendor[i] = "done" /\ ~AskFirst -> "recall"
    [] Unknown(i) -> "ask"
    [] OTHER -> "run"

Receipt(p, first) == IF p = "exposed" /\ first THEN "received" ELSE p
Takes(i, p, j) ==
  /\ p \in {"received", "working"} /\ log[i].lane \in live
  /\ (j = i \/ j \notin retired \/ ~NeedAnchor)

Respond(i, lost) ==
  LET d == Doing(i)
      gives == d \in {"answer", "recall"}
      j == IF d = "recall" THEN i ELSE anchor[i]
      p == IF lost THEN log[i].phase ELSE Receipt(log[i].phase, ~(AnswerFirst /\ gives))
      taken == ~lost /\ gives /\ Takes(i, p, j)
  IN /\ i \in Hosted /\ Open(log[i]) /\ log[i].lane \in live \cap seen[i]
     /\ log' = [log EXCEPT ![i].phase = IF taken THEN "answered" ELSE p]
     /\ work' = [work EXCEPT ![i] = CASE d \in {"run", "go"} -> "running"
                                      [] d = "ask" -> "asking"
                                      [] OTHER -> work[i]]
     /\ rec' = [rec EXCEPT ![i] = CASE taken -> "none"
                                    [] gives -> "answer"
                                    [] d \in {"run", "go"} -> "begun"
                                    [] OTHER -> rec[i]]
     /\ made' = [made EXCEPT ![i] = made[i] \/ d = "recall"]
     /\ runs' = [runs EXCEPT ![i] = IF d = "run" THEN runs[i] + 1 ELSE runs[i]]
     /\ goes' = [goes EXCEPT ![i] = IF d = "go" THEN goes[i] + 1 ELSE goes[i]]
     /\ owed' = [owed EXCEPT ![i] = owed[i] /\ d \notin {"go", "recall"}]
     /\ vendor' = [vendor EXCEPT ![i] = IF d \in {"run", "go"} THEN "none" ELSE vendor[i]]
     /\ anchor' = [anchor EXCEPT ![i] = j]
     /\ Wrote
     /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired>>

Echo(i) ==
  /\ work[i] = "running" /\ log[i].phase = "received" /\ log[i].lane \in live
  /\ log' = [log EXCEPT ![i].phase = "working"] /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired, hosts>>

Ends(i) ==
  /\ work[i] = "running" /\ vendor[i] = "none"
  /\ vendor' = [vendor EXCEPT ![i] = "done"]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<work, rec, made, runs, anchor, goes, owed>>

Finish(S) ==
  /\ \E a \in Agents : \A i \in S : log[i].lane = a
  /\ \A i \in S : work[i] = "running" /\ vendor[i] = "done"
  /\ \E j \in S : anchor' = [i \in Ids |-> IF i \in S THEN j ELSE anchor[i]]
  /\ work' = [i \in Ids |-> IF i \in S THEN "none" ELSE work[i]]
  /\ rec' = [i \in Ids |-> IF i \in S /\ ~DropOnEnd THEN "answer" ELSE rec[i]]
  /\ made' = [i \in Ids |-> made[i] \/ i \in S]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<runs, vendor, goes, owed>>

Post(i) ==
  /\ rec[i] = "answer"
  /\ \/ /\ Takes(i, log[i].phase, anchor[i])
        /\ log' = [log EXCEPT ![i].phase = "answered"] /\ Dirty
        /\ rec' \in {rec, [rec EXCEPT ![i] = "none"]}
     \/ /\ TakeOld /\ log[i].phase = "interrupted"
        /\ log' = [log EXCEPT ![i].phase = "answered"] /\ Dirty /\ UNCHANGED rec
     \/ /\ DropOnRefusal /\ rec' = [rec EXCEPT ![i] = "none"]
        /\ UNCHANGED <<log, inspected>>
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<work, made, runs, vendor, anchor, goes, owed>>

Crash(a) ==
  /\ \E i \in Ids : /\ log[i].lane = a
                    /\ work[i] # "none" \/ (DropOnRestart /\ rec[i] = "answer")
  /\ work' = [i \in Ids |-> IF log[i].lane = a THEN "none" ELSE work[i]]
  /\ rec' = [i \in Ids |->
               IF log[i].lane = a /\ DropOnRestart /\ rec[i] = "answer" THEN "none" ELSE rec[i]]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<made, runs, vendor, anchor, goes, owed>>

Cut(a) ==
  LET hit == {i \in Ids : log[i].lane = a /\ work[i] = "running"}
      on == {i \in hit : goes[i] < GoMax \/ GoForever}
  IN /\ hit # {}
     /\ work' = [i \in Ids |-> IF i \in hit THEN "none" ELSE work[i]]
     /\ rec' = [i \in Ids |-> IF i \in on /\ ~ForgetCut THEN "cut" ELSE rec[i]]
     /\ owed' = [i \in Ids |-> owed[i] \/ i \in on]
     /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
     /\ UNCHANGED <<made, runs, vendor, anchor, goes>>

Choose(i, yes) ==
  /\ work[i] = "asking"
  /\ work' = [work EXCEPT ![i] = IF yes THEN "running" ELSE "none"]
  /\ rec' = [rec EXCEPT ![i] = IF yes THEN "begun" ELSE "answer"]
  /\ made' = [made EXCEPT ![i] = made[i] \/ ~yes] /\ anchor' = [anchor EXCEPT ![i] = i]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<runs, vendor, goes, owed>>

Retire(i) ==
  /\ log[i].phase \in {"answered", "interrupted"} /\ i \notin retired
  /\ \E k \in Ids \ {i} : anchor[k] = i
  /\ retired' = retired \cup {i} /\ Dirty
  /\ UNCHANGED <<log, live, seen, sending, pending, reviewed, stale, hosts>>

Inspect ==
  /\ ~Managed /\ live = {1} /\ inspected' = "valid" /\ reviewed' = Exposed
  /\ UNCHANGED <<log, live, seen, sending, pending, stale, retired, hosts>>

Commit(a) ==
  /\ a \in live
  /\ IF Managed THEN /\ live = Agents /\ live' = live \ {a}
                     /\ pending' = {i \in Exposed : log[i].lane = a}
                     /\ UNCHANGED stale
                ELSE /\ live = {1} /\ live' = {2}
                     /\ inspected = "valid" \/ (AllowStale /\ inspected = "old")
                     /\ pending' = Exposed /\ stale' = (inspected # "valid")
  /\ inspected' = "none"
  /\ UNCHANGED <<log, seen, sending, reviewed, retired, hosts>>

Recover ==
  /\ pending # {}
  /\ log' = [i \in Ids |-> IF i \in pending \/ CutAll
                         THEN [log[i] EXCEPT !.phase = "interrupted"] ELSE log[i]]
  /\ pending' = {}
  /\ UNCHANGED <<live, seen, sending, inspected, reviewed, stale, retired, hosts>>

Restart ==
  /\ Dirty /\ UNCHANGED <<log, live, seen, sending, pending, reviewed, stale, retired, hosts>>
Next ==
  \/ FinishSend
  \/ /\ sending = 0
     /\ \/ Restart \/ Recover
        \/ \E a \in Agents : Crash(a) \/ Cut(a)
        \/ \E S \in (SUBSET Ids) \ {{}} : Finish(S)
        \/ \E i \in Ids : Ends(i)
        \/ /\ pending = {}
           /\ \/ Inspect
              \/ \E a \in Agents : Commit(a)
              \/ \E i \in Ids : Reconnect(i) \/ (\E a \in Agents : Expose(i, a) \/ Ack(i, a))
              \/ \E i \in Ids : \/ Respond(i, TRUE) \/ Respond(i, FALSE) \/ Echo(i)
                                \/ Post(i) \/ Retire(i) \/ Choose(i, TRUE) \/ Choose(i, FALSE)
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
KeptUntilHeard == \A i \in Ids :
    made[i] /\ Open(log[i]) /\ log[i].lane \in live => rec[i] = "answer"
OneRun == \A i \in Ids : runs[i] <= 1
PersonLast == \A i \in Ids : work[i] = "asking" => vendor[i] = "none"
CutGoesOn == \A i \in Ids : work[i] = "asking" => ~owed[i]
OnlyCut == [][\A i \in Ids : goes'[i] # goes[i] => owed[i]]_vars
Bounded == \A i \in Ids : goes[i] <= GoMax
Delivers == [][\A i \in Ids : Respond(i, FALSE) => rec'[i] # "answer"]_vars
=============================================================================
