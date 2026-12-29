----------------------------- MODULE Schedule -----------------------------
EXTENDS Naturals, Sequences
CONSTANTS Period, Times, Last, RunsMax, SwitchesMax, Start, End,
          SplitDue, CatchUp, IgnoreOff, IgnoreWindow, SkipMissed, IgnoreDone,
          StepOver
VARIABLES clock, due, decided, passed, pending, on, switches, done
vars == <<clock, due, decided, passed, pending, on, switches, done>>
IsDue(t) == t % Period \in Times
After(c) == IF StepOver THEN ((c \div Period) + 1) * Period
            ELSE CHOOSE t \in (c + 1)..(c + Period) :
                   IsDue(t) /\ \A u \in (c + 1)..(t - 1) : ~IsDue(u)
Within(d, c) == Start <= d /\ d <= End /\ c <= End
Init == /\ clock = 0 /\ due = 0 /\ decided = <<>> /\ passed = <<>> /\ pending = FALSE
        /\ on = TRUE /\ switches = 0 /\ done = FALSE
Tick == /\ clock < Last /\ clock' = clock + 1
        /\ UNCHANGED <<due, decided, passed, pending, on, switches, done>>
Fire == /\ (on \/ IgnoreOff) /\ ~pending /\ clock >= due
        /\ LET runs == (Within(due, clock) \/ IgnoreWindow)
                      /\ (~done \/ IgnoreDone) /\ Len(decided) < RunsMax
                      /\ ~(SkipMissed /\ clock > due)
           IN /\ decided' = IF runs THEN Append(decided, [due |-> due, at |-> clock])
                            ELSE decided
              /\ passed' = IF runs THEN passed
                           ELSE Append(passed, [due |-> due, at |-> clock,
                                                full |-> Len(decided) >= RunsMax,
                                                done |-> done])
        /\ IF SplitDue THEN pending' = TRUE /\ UNCHANGED due
           ELSE due' = (IF CatchUp THEN After(due) ELSE After(clock)) /\ UNCHANGED pending
        /\ UNCHANGED <<clock, on, switches, done>>
Advance == /\ pending /\ due' = After(clock) /\ pending' = FALSE
           /\ UNCHANGED <<clock, decided, passed, on, switches, done>>
Lost == /\ pending /\ pending' = FALSE
        /\ UNCHANGED <<clock, due, decided, passed, on, switches, done>>
Switch == /\ switches < SwitchesMax /\ on' = ~on /\ switches' = switches + 1
          /\ done' = (done /\ on)
          /\ UNCHANGED <<clock, due, decided, passed, pending>>
Say == /\ Len(decided) > 0 /\ ~done /\ done' = TRUE
       /\ UNCHANGED <<clock, due, decided, passed, pending, on, switches>>
Restart == UNCHANGED vars
Next == Tick \/ Fire \/ Advance \/ Lost \/ Switch \/ Say \/ Restart
Spec == Init /\ [][Next]_vars /\ WF_vars(Fire) /\ WF_vars(Advance)

Runs == 1..Len(decided)
OncePerDue == \A i, j \in Runs : i # j => decided[i].due # decided[j].due
MissedOnce == \A i, j \in Runs : i # j => decided[i].at # decided[j].at
OnlyWhenDue == \A i \in Runs : decided[i].at >= decided[i].due /\ IsDue(decided[i].due)
DueAhead == ~pending => \A i \in Runs : decided[i].due < due
InWindow == \A i \in Runs : Within(decided[i].due, decided[i].at)
MissedRun == \A i \in 1..Len(passed) : ~Within(passed[i].due, passed[i].at) \/ passed[i].full
                                      \/ passed[i].done
NextTime == [][due' # due => \A t \in (clock + 1)..(due' - 1) : ~IsDue(t)]_vars
StartsOnlyOn == [][Len(decided') > Len(decided) => on]_vars
NothingAfterDone == [][Len(decided') > Len(decided) => ~done]_vars
Fires == <>[]on => \A t \in 0..Last : (due = t /\ clock >= t) ~> due > t
=============================================================================
