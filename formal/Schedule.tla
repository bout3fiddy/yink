----------------------------- MODULE Schedule -----------------------------
EXTENDS Naturals, Sequences
\* A scheduled workflow on a durable clock. Its next due time is kept with it;
\* a run is decided in the same write that moves the due time past now, so a
\* due time runs at most once and a host down for several runs once on return.
\* Runs beyond the bound are refused, and the due time still moves on.
CONSTANTS Period, Last, RunsMax, SwitchesMax, SplitDue, CatchUp, IgnoreOff
VARIABLES clock, due, decided, pending, on, switches
vars == <<clock, due, decided, pending, on, switches>>
After(c) == ((c \div Period) + 1) * Period
Init == /\ clock = 0 /\ due = 0 /\ decided = <<>> /\ pending = FALSE
        /\ on = TRUE /\ switches = 0
\* Time passes whether or not the host is up to see it.
Tick == /\ clock < Last /\ clock' = clock + 1
        /\ UNCHANGED <<due, decided, pending, on, switches>>
Fire == /\ (on \/ IgnoreOff) /\ ~pending /\ clock >= due
        /\ decided' = IF Len(decided) < RunsMax
                      THEN Append(decided, [due |-> due, at |-> clock]) ELSE decided
        /\ IF SplitDue THEN pending' = TRUE /\ UNCHANGED due
           ELSE due' = (IF CatchUp THEN due + Period ELSE After(clock)) /\ UNCHANGED pending
        /\ UNCHANGED <<clock, on, switches>>
\* SplitDue only: the due time is written after the run, and a crash between
\* the two writes loses it.
Advance == /\ pending /\ due' = After(clock) /\ pending' = FALSE
           /\ UNCHANGED <<clock, decided, on, switches>>
Lost == /\ pending /\ pending' = FALSE /\ UNCHANGED <<clock, due, decided, on, switches>>
Switch == /\ switches < SwitchesMax /\ on' = ~on /\ switches' = switches + 1
          /\ UNCHANGED <<clock, due, decided, pending>>
Restart == UNCHANGED vars
Next == Tick \/ Fire \/ Advance \/ Lost \/ Switch \/ Restart
Spec == Init /\ [][Next]_vars /\ WF_vars(Fire) /\ WF_vars(Advance)

Runs == 1..Len(decided)
OncePerDue == \A i, j \in Runs : i # j => decided[i].due # decided[j].due
MissedOnce == \A i, j \in Runs : i # j => decided[i].at # decided[j].at
OnlyWhenDue == \A i \in Runs : decided[i].at >= decided[i].due
DueAhead == ~pending => \A i \in Runs : decided[i].due < due
StartsOnlyOn == [][Len(decided') > Len(decided) => on]_vars
Fires == <>[]on => \A t \in 0..Last : (due = t /\ clock >= t) ~> due > t
=============================================================================
