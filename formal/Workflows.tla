----------------------------- MODULE Workflows -----------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* Workflows run as requests; triggers read the board event stream. A run is
\* decided with the reader's cursor in one write, then queued by its own id.
\* The stream notes each ended request once. The flag, switched off while the
\* host runs, starts nothing more. See Workflows.md.
CONSTANTS Wf, None, Slots, PlaysMax, DepthMax, SwitchesMax,
          AllowCycle, SkipDepth, SplitCursor, FreshId, ForgetNoted, StartOnAny, IgnoreOff
VARIABLES trigger, plays, phase, wf, cause, chain, journal, queued, outcome,
          stream, noted, cursor, pending, on, switches
work == <<trigger,plays,phase,wf,cause,chain,journal,queued,outcome,
          stream,noted,cursor,pending>>
flag == <<on, switches>>
vars == <<work, flag>>
Ended == {"done","failed","stopped"}
Free == {r \in Slots : phase[r] = "free"}
\* The workflows reached by following triggers upstream from x, x included.
Above(x) == LET R[n \in 0..Cardinality(Wf)] ==
                  IF n = 0 THEN {x}
                  ELSE R[n-1] \cup ({trigger[w] : w \in R[n-1]} \ {None})
            IN R[Cardinality(Wf)]
Follower(w) == {v \in Wf : trigger[v] = w}
Init == /\ trigger = [w \in Wf |-> None] /\ plays = 0
        /\ phase = [r \in Slots |-> "free"] /\ wf = [r \in Slots |-> None]
        /\ cause = [r \in Slots |-> 0] /\ chain = [r \in Slots |-> {}]
        /\ journal = [r \in Slots |-> "none"] /\ queued = [r \in Slots |-> 0]
        /\ outcome = [r \in Slots |-> "none"] /\ stream = <<>>
        /\ noted = [r \in Slots |-> FALSE] /\ cursor = 0 /\ pending = FALSE
        /\ on = TRUE /\ switches = 0
Decide(r, w, c, above) ==
  /\ wf' = [wf EXCEPT ![r] = w]
  /\ cause' = [cause EXCEPT ![r] = c] /\ chain' = [chain EXCEPT ![r] = above]
\* An agent adds a trigger: refused when it closes a cycle.
Follow(v, up) == /\ on /\ trigger[v] = None /\ v # up /\ Follower(up) = {}
                 /\ (AllowCycle \/ v \notin Above(up))
                 /\ trigger' = [trigger EXCEPT ![v] = up]
                 /\ UNCHANGED <<plays,phase,wf,cause,chain,journal,queued,outcome,
                                stream,noted,cursor,pending>>
Play(w) == /\ on /\ plays < PlaysMax
           /\ \E r \in Free : Decide(r, w, 0, {}) /\ phase' = [phase EXCEPT ![r] = "starting"]
           /\ plays' = plays + 1
           /\ UNCHANGED <<trigger,journal,queued,outcome,stream,noted,cursor,pending>>
\* The board queues the run's request by its id: a replay returns the receipt.
Queue(r) == /\ phase[r] = "starting" /\ (on \/ IgnoreOff)
            /\ (journal[r] = "none" \/ FreshId)
            /\ journal' = [journal EXCEPT ![r] = "open"]
            /\ queued' = [queued EXCEPT ![r] = @ + 1]
            /\ UNCHANGED <<trigger,plays,phase,wf,cause,chain,outcome,stream,noted,cursor,pending>>
Started(r) == /\ phase[r] = "starting" /\ journal[r] # "none"
              /\ phase' = [phase EXCEPT ![r] = "started"]
              /\ UNCHANGED <<trigger,plays,wf,cause,chain,journal,queued,outcome,
                             stream,noted,cursor,pending>>
\* The board refuses it (full, gone): the run ends failed, its one outcome.
Refused(r) == /\ on /\ phase[r] = "starting" /\ journal[r] = "none"
              /\ phase' = [phase EXCEPT ![r] = "ended"]
              /\ outcome' = [outcome EXCEPT ![r] = "failed"]
              /\ UNCHANGED <<trigger,plays,wf,cause,chain,journal,queued,stream,noted,
                             cursor,pending>>
\* The agent answers, fails, is interrupted (failed) or the person stops it.
Agent(r) == /\ journal[r] = "open" /\ \E o \in Ended : journal' = [journal EXCEPT ![r] = o]
            /\ UNCHANGED <<trigger,plays,phase,wf,cause,chain,queued,outcome,stream,noted,
                           cursor,pending>>
\* The stream notes an ended request, once, with its outcome.
Note(r) == /\ journal[r] \in Ended /\ (~noted[r] \/ ForgetNoted)
           /\ stream' = Append(stream, [run |-> r, outcome |-> journal[r]])
           /\ noted' = [noted EXCEPT ![r] = TRUE]
           /\ UNCHANGED <<trigger,plays,phase,wf,cause,chain,journal,queued,outcome,
                          cursor,pending>>
\* The trigger reader consumes the next event: ends the run and decides its
\* follower, with the cursor, in one write (SplitCursor: the cursor after).
Consume == LET i == cursor + 1
               e == stream[i]
               r == e.run
               next == Follower(wf[r])
               go == (e.outcome = "done" \/ StartOnAny) /\ next # {}
                     /\ (Cardinality(chain[r]) < DepthMax \/ SkipDepth)
           IN /\ on /\ cursor < Len(stream) /\ ~pending
              /\ IF go THEN \E s \in Free \ {r}, v \in next :
                              /\ Decide(s, v, i, chain[r] \cup {wf[r]})
                              /\ phase' = [phase EXCEPT ![r] = "ended", ![s] = "starting"]
                         ELSE /\ phase' = [phase EXCEPT ![r] = "ended"]
                              /\ UNCHANGED <<wf,cause,chain>>
              /\ outcome' = [outcome EXCEPT ![r] = e.outcome]
              /\ IF SplitCursor THEN pending' = TRUE /\ UNCHANGED cursor
                 ELSE cursor' = i /\ UNCHANGED pending
              /\ UNCHANGED <<trigger,plays,journal,queued,stream,noted>>
\* SplitCursor only: a crash before this write replays the event.
Advance == /\ pending /\ pending' = FALSE /\ cursor' = cursor + 1
           /\ UNCHANGED <<trigger,plays,phase,wf,cause,chain,journal,queued,outcome,stream,noted>>
Replay == /\ pending /\ SplitCursor /\ pending' = FALSE
          /\ UNCHANGED <<trigger,plays,phase,wf,cause,chain,journal,queued,outcome,stream,noted,
                         cursor>>
\* Every variable is durable: a restart changes nothing but what is in memory.
Restart == UNCHANGED work
\* The person switches the flag; the host reads it before each start.
Switch == /\ switches < SwitchesMax /\ on' = ~on /\ switches' = switches + 1
          /\ UNCHANGED work
Next == \/ Switch
        \/ /\ UNCHANGED flag
           /\ \/ Restart \/ \E v, up \in Wf : Follow(v, up)
              \/ \E w \in Wf : Play(w)
              \/ \E r \in Slots : Queue(r) \/ Started(r) \/ Refused(r) \/ Agent(r) \/ Note(r)
              \/ Consume \/ Advance \/ Replay
Spec == Init /\ [][Next]_vars /\ WF_work(Consume) /\ WF_work(Advance)
        /\ \A r \in Slots : WF_work(Queue(r)) /\ WF_work(Started(r)) /\ WF_work(Note(r))

Used == {r \in Slots : phase[r] # "free"}
AtMostOnce == \A r \in Slots : queued[r] <= 1
OnePerCause == \A r, s \in Used : r # s /\ cause[r] > 0 => cause[r] # cause[s]
Acyclic == \A w \in Wf : trigger[w] # None => w \notin Above(trigger[w])
NoRestart == \A r \in Used : wf[r] \notin chain[r]
ChainBound == \A r \in Used : Cardinality(chain[r]) <= DepthMax
OneOutcome == \A r \in Slots : Cardinality({i \in 1..Len(stream) : stream[i].run = r}) <= 1
DoneOnly == \A r \in Used : cause[r] > 0 => stream[cause[r]].outcome = "done"
OutcomeFinal == [][\A r \in Slots : outcome[r] # "none" => outcome'[r] = outcome[r]]_vars
StartsOnlyOn == [][\A r \in Slots : queued'[r] > queued[r] => on]_vars
EndsReported == <>[]on => \A r \in Slots : journal[r] \in Ended ~> phase[r] = "ended"
Waiting(i) == /\ i \in cursor+1..Len(stream) /\ stream[i].outcome = "done"
              /\ Follower(wf[stream[i].run]) # {}
              /\ Cardinality(chain[stream[i].run]) < DepthMax
Follows == <>[]on => \A i \in 1..Cardinality(Slots) :
             Waiting(i) ~> \E r \in Slots : cause[r] = i /\ phase[r] \in {"started","ended"}
=============================================================================
