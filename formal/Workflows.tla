----------------------------- MODULE Workflows -----------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* Workflows run as requests. A run starts when someone plays it: the person's
\* Play or an agent's `workflow-play`, each with a key; the same key is the same
\* run. A run is decided in one write, then queued by its own id. The stream
\* notes each ended request once, and the reader ends the run from it. The flag,
\* switched off while the host runs, starts nothing more. Every workflow has a
\* model, and every run is run by a fresh agent started for it: each agent started
\* asks to take it, and only the first ask queues it, addressed to that agent;
\* one never taken in time fails. No agent already on the board takes a run
\* (BoardTakes is the rule broken). See Workflows.md.
CONSTANTS Wf, None, Slots, Keys, Players, PlaysMax, SwitchesMax, LaunchMax,
          ForgetKey, FreshId, ForgetNoted, IgnoreOff, TakeTaken, BoardTakes,
          ReauthFailed
VARIABLES plays, phase, wf, key, by, journal, queued, outcome,
          stream, noted, cursor, on, switches, launched, asked, takers
work == <<plays,phase,wf,key,by,journal,queued,outcome,stream,noted,cursor,
          launched,asked,takers>>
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
        /\ launched = [r \in Slots |-> 0] /\ asked = [r \in Slots |-> 0]
        /\ takers = [r \in Slots |-> 0]
\* Someone plays w with key k: the person on the page or an agent by its binding.
\* A key already played for w is a replay: the run it made, and nothing new.
Play(w, k, p) ==
  /\ on /\ plays < PlaysMax /\ plays' = plays + 1
  /\ IF (\E r \in Used : wf[r] = w /\ key[r] = k) /\ ~ForgetKey
     THEN UNCHANGED <<phase,wf,key,by>>
     ELSE \E r \in Free :
            /\ phase' = [phase EXCEPT ![r] = "starting"] /\ wf' = [wf EXCEPT ![r] = w]
            /\ key' = [key EXCEPT ![r] = k] /\ by' = [by EXCEPT ![r] = p]
  /\ UNCHANGED <<journal,queued,outcome,stream,noted,cursor,launched,asked,takers>>
\* The board's own agents queuing the run: never, but where the rule is broken.
\* A run is queued only by the agent started for it (Take).
Queue(r) == /\ BoardTakes /\ phase[r] = "starting" /\ (on \/ IgnoreOff)
            /\ (journal[r] = "none" \/ FreshId)
            /\ journal' = [journal EXCEPT ![r] = "open"]
            /\ queued' = [queued EXCEPT ![r] = @ + 1]
            /\ UNCHANGED <<plays,phase,wf,key,by,outcome,stream,noted,cursor,launched,asked,takers>>
\* The host starts an agent for the run, at its model; again after a restart.
Launch(r) == /\ phase[r] = "starting" /\ on
             /\ launched[r] < LaunchMax /\ launched' = [launched EXCEPT ![r] = @ + 1]
             /\ UNCHANGED <<plays,phase,wf,key,by,journal,queued,outcome,stream,noted,
                            cursor,asked,takers>>
\* An agent started for the run, joined, asks to take it. The first ask of a run
\* still starting queues it, addressed to the one asking; any other ask, or one
\* while the flag is off, is refused, and that agent ends. The board queues the
\* request by the run's own id: a replay returns the first receipt (FreshId breaks it).
Take(r) == /\ asked[r] < launched[r] /\ asked' = [asked EXCEPT ![r] = @ + 1]
           /\ IF phase[r] = "starting" /\ (on \/ IgnoreOff)
                 /\ (asked'[r] = launched[r] \/ ReauthFailed)
                 /\ (journal[r] = "none" \/ TakeTaken \/ FreshId)
              THEN /\ journal' = [journal EXCEPT ![r] = "open"]
                   /\ queued' = [queued EXCEPT ![r] =
                                   IF journal[r] = "none" \/ FreshId THEN @ + 1 ELSE @]
                   /\ takers' = [takers EXCEPT ![r] = @ + 1]
              ELSE UNCHANGED <<journal,queued,takers>>
           /\ UNCHANGED <<plays,phase,wf,key,by,outcome,stream,noted,cursor,launched>>
Started(r) == /\ phase[r] = "starting" /\ journal[r] # "none"
              /\ phase' = [phase EXCEPT ![r] = "started"]
              /\ UNCHANGED <<plays,wf,key,by,journal,queued,outcome,stream,noted,cursor,
                             launched,asked,takers>>
\* The board refuses it (full, gone), or no agent started for it took it in
\* time: the run ends failed, its one outcome.
Refused(r) == /\ on /\ phase[r] = "starting" /\ journal[r] = "none"
              /\ phase' = [phase EXCEPT ![r] = "ended"]
              /\ outcome' = [outcome EXCEPT ![r] = "failed"]
              /\ UNCHANGED <<plays,wf,key,by,journal,queued,stream,noted,cursor,launched,asked,takers>>
\* The agent answers, fails, is interrupted (failed) or the person stops it.
Agent(r) == /\ journal[r] = "open" /\ \E o \in Ended : journal' = [journal EXCEPT ![r] = o]
            /\ UNCHANGED <<plays,phase,wf,key,by,queued,outcome,stream,noted,cursor,launched,asked,takers>>
\* The stream notes an ended request, once, with its outcome.
Note(r) == /\ journal[r] \in Ended /\ (~noted[r] \/ ForgetNoted)
           /\ stream' = Append(stream, [run |-> r, outcome |-> journal[r]])
           /\ noted' = [noted EXCEPT ![r] = TRUE]
           /\ UNCHANGED <<plays,phase,wf,key,by,journal,queued,outcome,cursor,launched,asked,takers>>
\* The reader ends the run from the next event, with its cursor, in one write.
Consume == LET r == stream[cursor + 1].run
           IN /\ on /\ cursor < Len(stream)
              /\ phase' = [phase EXCEPT ![r] = "ended"]
              /\ outcome' = [outcome EXCEPT ![r] =
                               IF @ = "none" THEN stream[cursor + 1].outcome ELSE @]
              /\ cursor' = cursor + 1
              /\ UNCHANGED <<plays,wf,key,by,journal,queued,stream,noted,launched,asked,takers>>
\* Every variable is durable, and an agent started outlives the board: a restart
\* changes nothing but what is in memory.
Restart == UNCHANGED work
\* The person switches the flag; the host reads it before each start.
Switch == /\ switches < SwitchesMax /\ on' = ~on /\ switches' = switches + 1
          /\ UNCHANGED work
Next == \/ Switch
        \/ /\ UNCHANGED flag
           /\ \/ Restart
              \/ \E w \in Wf, k \in Keys, p \in Players : Play(w, k, p)
              \/ \E r \in Slots : Queue(r) \/ Started(r) \/ Refused(r) \/ Agent(r) \/ Note(r)
              \/ \E r \in Slots : Launch(r) \/ Take(r)
              \/ Consume
Spec == Init /\ [][Next]_vars /\ WF_work(Consume)
        /\ \A r \in Slots : WF_work(Queue(r)) /\ WF_work(Started(r)) /\ WF_work(Note(r))

AtMostOnce == \A r \in Slots : queued[r] <= 1
OnePerKey == \A r, s \in Used : r # s /\ wf[r] = wf[s] => key[r] # key[s]
SaysWho == \A r \in Used : by[r] \in Players
\* Every run is taken by one agent, started for it, and by no other.
OneTaker == \A r \in Slots : takers[r] <= 1
OwnModel == \A r \in Slots : journal[r] # "none" => takers[r] = 1
OneOutcome == \A r \in Slots : Cardinality({i \in 1..Len(stream) : stream[i].run = r}) <= 1
OutcomeFinal == [][\A r \in Slots : outcome[r] # "none" => outcome'[r] = outcome[r]]_vars
StartsOnlyOn == [][\A r \in Slots : queued'[r] > queued[r] => on]_vars
CurrentAttempt == [][\A r \in Slots : takers'[r] > takers[r] => asked'[r] = launched[r]]_vars
EndsReported == <>[]on => \A r \in Slots : journal[r] \in Ended ~> phase[r] = "ended"
=============================================================================
