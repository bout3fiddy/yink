----------------------------- MODULE Schedule -----------------------------
EXTENDS Naturals, Sequences
\* A scheduled workflow on a durable clock, due at each of its Times in every
\* Period, a day. Its next due time is kept with it;
\* a run is decided in the same write that moves the due time past now, so a
\* due time runs at most once and a host down for several runs once on return.
\* Runs beyond the bound are refused, and the due time still moves on. A
\* schedule may have a window, a first and a last day: a due time outside it, or
\* a moment past its end, runs nothing and only moves on. A schedule may end when
\* its agent says it is done: from then nothing runs, until it is switched on anew.
CONSTANTS Period, Times, Last, RunsMax, SwitchesMax, Start, End,
          SplitDue, CatchUp, IgnoreOff, IgnoreWindow, SkipMissed, IgnoreDone,
          StepOver
VARIABLES clock, due, decided, passed, pending, on, switches, done
vars == <<clock, due, decided, passed, pending, on, switches, done>>
IsDue(t) == t % Period \in Times
\* StepOver: only the first time of each day is found.
After(c) == IF StepOver THEN ((c \div Period) + 1) * Period
            ELSE CHOOSE t \in (c + 1)..(c + Period) :
                   IsDue(t) /\ \A u \in (c + 1)..(t - 1) : ~IsDue(u)
Within(d, c) == Start <= d /\ d <= End /\ c <= End
Init == /\ clock = 0 /\ due = 0 /\ decided = <<>> /\ passed = <<>> /\ pending = FALSE
        /\ on = TRUE /\ switches = 0 /\ done = FALSE
\* Time passes whether or not the host is up to see it.
Tick == /\ clock < Last /\ clock' = clock + 1
        /\ UNCHANGED <<due, decided, passed, pending, on, switches, done>>
\* SkipMissed: a due time found already past on restart is passed over.
\* CatchUp: every time missed is taken in turn, one after the other.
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
\* SplitDue only: the due time is written after the run, and a crash between
\* the two writes loses it.
Advance == /\ pending /\ due' = After(clock) /\ pending' = FALSE
           /\ UNCHANGED <<clock, decided, passed, on, switches, done>>
Lost == /\ pending /\ pending' = FALSE
        /\ UNCHANGED <<clock, due, decided, passed, on, switches, done>>
Switch == /\ switches < SwitchesMax /\ on' = ~on /\ switches' = switches + 1
          /\ done' = (done /\ on)
          /\ UNCHANGED <<clock, due, decided, passed, pending>>
\* The agent of a run says the work is done. Said again, nothing changes.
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
\* A due time inside the window, found while the window is open, runs, however
\* late the host came back to it, unless the runs are full.
MissedRun == \A i \in 1..Len(passed) : ~Within(passed[i].due, passed[i].at) \/ passed[i].full
                                      \/ passed[i].done
\* While it may run, no time of the day is stepped over unseen: the next due time
\* is the first after the clock was last looked at.
NextTime == [][due' # due => \A t \in (clock + 1)..(due' - 1) : ~IsDue(t)]_vars
StartsOnlyOn == [][Len(decided') > Len(decided) => on]_vars
NothingAfterDone == [][Len(decided') > Len(decided) => ~done]_vars
Fires == <>[]on => \A t \in 0..Last : (due = t /\ clock >= t) ~> due > t
=============================================================================
