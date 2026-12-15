----------------------------- MODULE Workflows -----------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* Workflows run as requests. A run starts when someone plays it: the person's
\* Play or an agent's `workflow-play`, each with a key; the same key is the same
\* run. A run is decided in one write, then queued by its own id. The stream
\* notes each ended request once, and the reader ends the run from it. The flag,
\* switched off while the host runs, starts nothing more. See Workflows.md.
CONSTANTS Wf, None, Slots, Keys, Players, PlaysMax, SwitchesMax,
          ForgetKey, FreshId, ForgetNoted, IgnoreOff
VARIABLES plays, phase, wf, key, by, journal, queued, outcome,
          stream, noted, cursor, on, switches
work == <<plays,phase,wf,key,by,journal,queued,outcome,stream,noted,cursor>>
flag == <<on, switches>>
vars == <<work, flag>>
Ended == {"done","failed","stopped"}
Free == {r \in Slots : phase[r] = "free"}
Used == {r \in Slots : phase[r] # "free"}
Init == /\ plays = 0
        /\ phase = [r \in Slots |-> "free"] /\ wf = [r \in Slots |-> None]
        /\ key = [r \in Slots |-> None] /\ by = [r \in Slots |-> None]
        /\ journal = [r \in Slots |-> "none"] /\ queued = [r \in Slots |-> 0]
        /\ outcome = [r \in Slots |-> "none"] /\ stream = <<>>
        /\ noted = [r \in Slots |-> FALSE] /\ cursor = 0
        /\ on = TRUE /\ switches = 0
\* Someone plays w with key k: the person on the page or an agent by its binding.
\* A key already played for w is a replay: the run it made, and nothing new.
Play(w, k, p) ==
  /\ on /\ plays < PlaysMax /\ plays' = plays + 1
  /\ IF (\E r \in Used : wf[r] = w /\ key[r] = k) /\ ~ForgetKey
     THEN UNCHANGED <<phase,wf,key,by>>
     ELSE \E r \in Free :
            /\ phase' = [phase EXCEPT ![r] = "starting"] /\ wf' = [wf EXCEPT ![r] = w]
            /\ key' = [key EXCEPT ![r] = k] /\ by' = [by EXCEPT ![r] = p]
  /\ UNCHANGED <<journal,queued,outcome,stream,noted,cursor>>
\* The board queues the run's request by its id: a replay returns the receipt.
Queue(r) == /\ phase[r] = "starting" /\ (on \/ IgnoreOff)
            /\ (journal[r] = "none" \/ FreshId)
            /\ journal' = [journal EXCEPT ![r] = "open"]
            /\ queued' = [queued EXCEPT ![r] = @ + 1]
            /\ UNCHANGED <<plays,phase,wf,key,by,outcome,stream,noted,cursor>>
Started(r) == /\ phase[r] = "starting" /\ journal[r] # "none"
              /\ phase' = [phase EXCEPT ![r] = "started"]
              /\ UNCHANGED <<plays,wf,key,by,journal,queued,outcome,stream,noted,cursor>>
\* The board refuses it (full, gone): the run ends failed, its one outcome.
Refused(r) == /\ on /\ phase[r] = "starting" /\ journal[r] = "none"
              /\ phase' = [phase EXCEPT ![r] = "ended"]
              /\ outcome' = [outcome EXCEPT ![r] = "failed"]
              /\ UNCHANGED <<plays,wf,key,by,journal,queued,stream,noted,cursor>>
\* The agent answers, fails, is interrupted (failed) or the person stops it.
Agent(r) == /\ journal[r] = "open" /\ \E o \in Ended : journal' = [journal EXCEPT ![r] = o]
            /\ UNCHANGED <<plays,phase,wf,key,by,queued,outcome,stream,noted,cursor>>
\* The stream notes an ended request, once, with its outcome.
Note(r) == /\ journal[r] \in Ended /\ (~noted[r] \/ ForgetNoted)
           /\ stream' = Append(stream, [run |-> r, outcome |-> journal[r]])
           /\ noted' = [noted EXCEPT ![r] = TRUE]
           /\ UNCHANGED <<plays,phase,wf,key,by,journal,queued,outcome,cursor>>
\* The reader ends the run from the next event, with its cursor, in one write.
Consume == LET r == stream[cursor + 1].run
           IN /\ on /\ cursor < Len(stream)
              /\ phase' = [phase EXCEPT ![r] = "ended"]
              /\ outcome' = [outcome EXCEPT ![r] =
                               IF @ = "none" THEN stream[cursor + 1].outcome ELSE @]
              /\ cursor' = cursor + 1
              /\ UNCHANGED <<plays,wf,key,by,journal,queued,stream,noted>>
\* Every variable is durable: a restart changes nothing but what is in memory.
Restart == UNCHANGED work
\* The person switches the flag; the host reads it before each start.
Switch == /\ switches < SwitchesMax /\ on' = ~on /\ switches' = switches + 1
          /\ UNCHANGED work
Next == \/ Switch
        \/ /\ UNCHANGED flag
           /\ \/ Restart
              \/ \E w \in Wf, k \in Keys, p \in Players : Play(w, k, p)
              \/ \E r \in Slots : Queue(r) \/ Started(r) \/ Refused(r) \/ Agent(r) \/ Note(r)
              \/ Consume
Spec == Init /\ [][Next]_vars /\ WF_work(Consume)
        /\ \A r \in Slots : WF_work(Queue(r)) /\ WF_work(Started(r)) /\ WF_work(Note(r))

AtMostOnce == \A r \in Slots : queued[r] <= 1
OnePerKey == \A r, s \in Used : r # s /\ wf[r] = wf[s] => key[r] # key[s]
SaysWho == \A r \in Used : by[r] \in Players
OneOutcome == \A r \in Slots : Cardinality({i \in 1..Len(stream) : stream[i].run = r}) <= 1
OutcomeFinal == [][\A r \in Slots : outcome[r] # "none" => outcome'[r] = outcome[r]]_vars
StartsOnlyOn == [][\A r \in Slots : queued'[r] > queued[r] => on]_vars
EndsReported == <>[]on => \A r \in Slots : journal[r] \in Ended ~> phase[r] = "ended"
=============================================================================
