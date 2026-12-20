-------------------------- MODULE VoiceMeter --------------------------
EXTENDS Naturals, Sequences
\* Bounded in-flight recorder clip sampling across pauses
\* (src/client/voice_heard.ts). At most Cap clips may be unreadable or in
\* flight at once, audio from before a pause is never shown after it, and
\* every finished clip updates the consecutive unreadable streak.
CONSTANTS Unbounded, KillAtCap, LeakPaused, IgnoreDiscarded
VARIABLES live, age, q, unread, streak, dead, shown
vars == <<live, age, q, unread, streak, dead, shown>>

Cap == 2
MaxAge == 2

Init ==
    /\ live = TRUE
    /\ age = 0
    /\ q = <<>>
    /\ unread = 0
    /\ streak = 0
    /\ dead = FALSE
    /\ shown = {}

Start ==
    /\ ~dead
    /\ live
    /\ IF Unbounded THEN Len(q) <= Cap ELSE unread + Len(q) < Cap
    /\ q' = Append(q, age)
    /\ UNCHANGED <<live, age, unread, streak, dead, shown>>

GiveUp ==
    /\ ~dead
    /\ IF KillAtCap THEN unread + Len(q) >= Cap ELSE unread >= Cap
    /\ dead' = TRUE
    /\ UNCHANGED <<live, age, q, unread, streak, shown>>

Take(ok) ==
    /\ Len(q) > 0
    /\ LET made == Head(q)
           stale == made # age
       IN /\ q' = Tail(q)
          /\ streak' = IF ok THEN 0 ELSE IF streak < Cap THEN streak + 1 ELSE Cap
          /\ unread' = IF IgnoreDiscarded /\ stale THEN unread
                       ELSE IF ok THEN 0 ELSE unread + 1
          /\ shown' = IF ok /\ (LeakPaused \/ ~stale) THEN shown \cup {made} ELSE shown
          /\ UNCHANGED <<live, age, dead>>

Pause ==
    /\ live
    /\ age < MaxAge
    /\ live' = FALSE
    /\ age' = age + 1
    /\ shown' = {}
    /\ UNCHANGED <<q, unread, streak, dead>>

Resume ==
    /\ ~live
    /\ live' = TRUE
    /\ UNCHANGED <<age, q, unread, streak, dead, shown>>

Idle == UNCHANGED vars

Next ==
    \/ Start
    \/ GiveUp
    \/ Take(TRUE)
    \/ Take(FALSE)
    \/ Pause
    \/ Resume
    \/ Idle

Spec == Init /\ [][Next]_vars

Bounded == unread + Len(q) <= Cap
NoStaleAudio == \A g \in shown : g = age
StreakExact == unread = streak
AliveWhileReadable == dead => streak >= Cap
=============================================================================
