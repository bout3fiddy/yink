------------------------------ MODULE Claims ------------------------------
EXTENDS Naturals, FiniteSets
\* Independent ordinary requests. A board either has a single owner
\* replaced by handoff, or two members, one of whom can be removed.
\* The member a request is exposed to holds its claim, and only an answer in
\* a claim still held is taken. The holder's host keeps what it handed its
\* agent, and then the answer, until the board has heard that answer: one
\* lost, refused or left behind by a restart is sent again, and the work is
\* not run again. Started again in the middle of the work, the host cannot
\* tell whether it was done: it asks the vendor's run, then the person, and
\* runs it again only on the person's word. A restart ends the vendor's run;
\* what that run recorded stays.
\* An agent stopped from outside, by a signal to its program or its host, is
\* not lost so: its host marks what was in hand as cut and opens the same
\* conversation again, where the agent reads what it had done. That work goes
\* on unasked, GoMax times at most; stopped again after that, the person is
\* asked as before.
CONSTANTS Ids, Managed, DropReplay, CutAll, AllowStale,
          DropOnEnd, DropOnRefusal, DropOnRestart, AnswerFirst, NeedAnchor,
          RerunUnknown, AskFirst, TakeOld,
          GoMax, ForgetCut, GoOnUnknown, GoForever
VARIABLES log, live, seen, sending, inspected, pending, reviewed, stale, retired,
          work, rec, made, runs, vendor, anchor, goes, owed
\* work: in the host's hands, "none", "running" or "asking" the person.
\* rec: what the host keeps on disk, "none", "begun", "cut" or the "answer".
\* goes: times cut work went on unasked. owed: it was cut and is to go on, for
\* the properties only.
\* made, runs: answers given and times the host handed it over unasked, for
\* the properties only. vendor: "done" once the vendor's run recorded an
\* answer. anchor: the request its turn began with.
hosts == <<work, rec, made, runs, vendor, anchor, goes, owed>>
vars == <<log, live, seen, sending, inspected, pending, reviewed, stale, retired, hosts>>
Agents == {1, 2}
\* The host is followed for two requests; a third, in DEEP, has only Ack.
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

\* The digest, change count, listener activity and incarnation are abstracted
\* by inspected. Any journal write invalidates an outstanding inspection.
Dirty == inspected' = IF inspected = "none" THEN "none" ELSE "old"
Wrote == IF log' = log THEN UNCHANGED inspected ELSE Dirty
Expose(i, a) ==
  /\ log[i] = Fresh /\ a \in live
  /\ log' = [log EXCEPT ![i] = [phase |-> "exposed", lane |-> a]]
  /\ sending' = i /\ Dirty
  /\ UNCHANGED <<live, seen, pending, reviewed, stale, retired, hosts>>

\* Only a definite first drop may undo exposure. A throw or crash before
\* knowing the outcome, and a backpressured send, all keep the claim.
FinishSend ==
  /\ sending # 0 /\ sending' = 0
  /\ \/ /\ log' = [log EXCEPT ![sending] = Fresh] /\ UNCHANGED seen
     \/ /\ UNCHANGED log
        /\ seen' = [seen EXCEPT ![sending] = @ \cup {log[sending].lane}]
  /\ UNCHANGED <<live, inspected, pending, reviewed, stale, retired, hosts>>

\* A dropped reconnect frame does not establish that the first send failed.
Reconnect(i) ==
  /\ i \in Exposed
  /\ log' = IF DropReplay THEN [log EXCEPT ![i] = Fresh] ELSE log
  /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired, hosts>>

\* Any host of the holder, of this code or older, telling the board how it goes.
Ack(i, a) ==
  /\ a \in live /\ log[i].lane = a /\ i \in Exposed
  /\ LET p == log[i].phase
         choices == CASE p = "exposed" -> {"received"}
                      [] p = "received" -> {"working", "answered"}
                      [] OTHER -> {"answered"}
     IN \E next \in choices : log' = [log EXCEPT ![i].phase = next]
  /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired, hosts>>

\* What the holder's host does with a request the board sends it, first or
\* again, by what it holds of it. In hand, only the receipt goes again.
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

\* The receipt goes before an answer: the board takes none while queued. An
\* answer is taken in a claim still held, whatever became of the request
\* its turn began with.
Receipt(p, first) == IF p = "exposed" /\ first THEN "received" ELSE p
Takes(i, p, j) ==
  /\ p \in {"received", "working"} /\ log[i].lane \in live
  /\ (j = i \/ j \notin retired \/ ~NeedAnchor)

\* Lost, nothing it sends reaches the board; it does all else as it would.
\* What it hands over is kept as begun first, an answer before it is sent.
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

\* Its agent takes the request into a turn, and the board is told so.
Echo(i) ==
  /\ work[i] = "running" /\ log[i].phase = "received" /\ log[i].lane \in live
  /\ log' = [log EXCEPT ![i].phase = "working"] /\ Dirty
  /\ UNCHANGED <<live, seen, sending, pending, reviewed, stale, retired, hosts>>

\* The vendor's run ends and records its answer, whether its host sees it or not.
Ends(i) ==
  /\ work[i] = "running" /\ vendor[i] = "none"
  /\ vendor' = [vendor EXCEPT ![i] = "done"]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<work, rec, made, runs, anchor, goes, owed>>

\* A turn of one host ends: its requests are answered together, each under
\* the request the turn began with.
Finish(S) ==
  /\ \E a \in Agents : \A i \in S : log[i].lane = a
  /\ \A i \in S : work[i] = "running" /\ vendor[i] = "done"
  /\ \E j \in S : anchor' = [i \in Ids |-> IF i \in S THEN j ELSE anchor[i]]
  /\ work' = [i \in Ids |-> IF i \in S THEN "none" ELSE work[i]]
  /\ rec' = [i \in Ids |-> IF i \in S /\ ~DropOnEnd THEN "answer" ELSE rec[i]]
  /\ made' = [i \in Ids |-> made[i] \/ i \in S]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<runs, vendor, goes, owed>>

\* The host sends a kept answer. Taken, its reply can still be lost. Refused,
\* by the board or on the way, the host keeps it; lost, nothing changes.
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

\* The host stops and is started again: what it held in hand is gone, and
\* what it kept on disk is not.
Crash(a) ==
  /\ \E i \in Ids : /\ log[i].lane = a
                    /\ work[i] # "none" \/ (DropOnRestart /\ rec[i] = "answer")
  /\ work' = [i \in Ids |-> IF log[i].lane = a THEN "none" ELSE work[i]]
  /\ rec' = [i \in Ids |->
               IF log[i].lane = a /\ DropOnRestart /\ rec[i] = "answer" THEN "none" ELSE rec[i]]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<made, runs, vendor, anchor, goes, owed>>

\* The agent of a host is stopped from outside, and the host knows it: its work
\* in hand is marked before anything else. A host stopped with it is a Crash
\* that follows. A question already before the person stays there.
Cut(a) ==
  LET hit == {i \in Ids : log[i].lane = a /\ work[i] = "running"}
      on == {i \in hit : goes[i] < GoMax \/ GoForever}
  IN /\ hit # {}
     /\ work' = [i \in Ids |-> IF i \in hit THEN "none" ELSE work[i]]
     /\ rec' = [i \in Ids |-> IF i \in on /\ ~ForgetCut THEN "cut" ELSE rec[i]]
     /\ owed' = [i \in Ids |-> owed[i] \/ i \in on]
     /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
     /\ UNCHANGED <<made, runs, vendor, anchor, goes>>

\* The person says whether to run it again; if not, it ends as it is, and that
\* end is the answer.
Choose(i, yes) ==
  /\ work[i] = "asking"
  /\ work' = [work EXCEPT ![i] = IF yes THEN "running" ELSE "none"]
  /\ rec' = [rec EXCEPT ![i] = IF yes THEN "begun" ELSE "answer"]
  /\ made' = [made EXCEPT ![i] = made[i] \/ ~yes] /\ anchor' = [anchor EXCEPT ![i] = i]
  /\ UNCHANGED <<log, live, seen, sending, inspected, pending, reviewed, stale, retired>>
  /\ UNCHANGED <<runs, vendor, goes, owed>>

\* A full journal lets go of an ended request another turn began with.
Retire(i) ==
  /\ log[i].phase \in {"answered", "interrupted"} /\ i \notin retired
  /\ \E k \in Ids \ {i} : anchor[k] = i
  /\ retired' = retired \cup {i} /\ Dirty
  /\ UNCHANGED <<log, live, seen, sending, pending, reviewed, stale, hosts>>

Inspect ==
  /\ ~Managed /\ live = {1} /\ inspected' = "valid" /\ reviewed' = Exposed
  /\ UNCHANGED <<log, live, seen, sending, pending, stale, retired, hosts>>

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
  /\ UNCHANGED <<log, seen, sending, reviewed, retired, hosts>>

Recover ==
  /\ pending # {}
  /\ log' = [i \in Ids |-> IF i \in pending \/ CutAll
                         THEN [log[i] EXCEPT !.phase = "interrupted"] ELSE log[i]]
  /\ pending' = {}
  /\ UNCHANGED <<live, seen, sending, inspected, reviewed, stale, retired, hosts>>

\* A restart after a registry commit still owes the same interruptions.
\* Repeated replay of a handoff is explored separately in Requests.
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
\* An answer is kept until the board has it, through a lost or refused
\* acknowledgement and a restart.
KeptUntilHeard == \A i \in Ids :
    made[i] /\ Open(log[i]) /\ log[i].lane \in live => rec[i] = "answer"
\* The host hands work to an agent once; again only on the person's word.
OneRun == \A i \in Ids : runs[i] <= 1
\* The person is asked only when the vendor's run has no answer to give.
PersonLast == \A i \in Ids : work[i] = "asking" => vendor[i] = "none"
\* Work cut from outside goes on, and the person is not asked of it; work whose
\* end is unknown for any other reason never goes on by itself; and none goes on
\* for ever.
CutGoesOn == \A i \in Ids : work[i] = "asking" => ~owed[i]
OnlyCut == [][\A i \in Ids : goes'[i] # goes[i] => owed[i]]_vars
Bounded == \A i \in Ids : goes[i] <= GoMax
\* Sent again with nothing lost, a kept answer ends its request.
Delivers == [][\A i \in Ids : Respond(i, FALSE) => rec'[i] # "answer"]_vars
=============================================================================
