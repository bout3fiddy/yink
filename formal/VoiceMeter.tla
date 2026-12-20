-------------------------- MODULE VoiceMeter --------------------------
EXTENDS Naturals, Sequences
\* Bounded in-flight recorder clip sampling and WebRTC fallback latch across
\* pauses and fallback restarts (src/client/voice_heard.ts). At most Cap clips
\* may be unreadable or in flight at once across live and retired fallback
\* instances, audio from before a pause is never shown after it, every finished
\* clip updates the consecutive unreadable streak, and pausing clears WebRTC's
\* prior-hearing latch so a deaf resumed call path cannot suppress recorder
\* clips.
CONSTANTS
    Unbounded, KillAtCap, LeakPaused, IgnoreDiscarded, KeepCallLatch, LeakOnStop
VARIABLES live, age, q, unread, streak, dead, shown, call_hears, call_deaf, orphan
vars == <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf, orphan>>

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
    /\ call_hears = FALSE
    /\ call_deaf = FALSE
    /\ orphan = 0

Start ==
    /\ ~dead
    /\ ~call_hears
    /\ live
    /\ IF Unbounded THEN Len(q) <= Cap ELSE unread + Len(q) < Cap
    /\ q' = Append(q, age)
    /\ UNCHANGED <<live, age, unread, streak, dead, shown, call_hears, call_deaf, orphan>>

GiveUp ==
    /\ ~dead
    /\ ~call_hears
    /\ IF KillAtCap THEN unread + Len(q) >= Cap ELSE unread >= Cap
    /\ dead' = TRUE
    /\ UNCHANGED <<live, age, q, unread, streak, shown, call_hears, call_deaf, orphan>>

Take(ok) ==
    /\ Len(q) > 0
    /\ LET made == Head(q)
           stale == made # age
       IN /\ q' = Tail(q)
          /\ streak' = IF ok THEN 0 ELSE IF streak < Cap THEN streak + 1 ELSE Cap
          /\ unread' = IF IgnoreDiscarded /\ stale THEN unread
                       ELSE IF ok THEN 0 ELSE unread + 1
          /\ shown' = IF ok /\ (LeakPaused \/ ~stale) THEN shown \cup {made} ELSE shown
          /\ UNCHANGED <<live, age, dead, call_hears, call_deaf, orphan>>

CallHear ==
    /\ live
    /\ ~call_deaf
    /\ ~call_hears
    /\ call_hears' = TRUE
    /\ orphan' = IF LeakOnStop THEN orphan + Len(q) ELSE orphan
    /\ q' = <<>>
    /\ unread' = 0
    /\ streak' = 0
    /\ dead' = FALSE
    /\ UNCHANGED <<live, age, shown, call_deaf>>

CallDrop ==
    /\ live
    /\ call_hears
    /\ call_hears' = FALSE
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_deaf, orphan>>

OrphanFinish ==
    /\ orphan > 0
    /\ orphan' = orphan - 1
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf>>

Pause ==
    /\ live
    /\ age < MaxAge
    /\ live' = FALSE
    /\ age' = age + 1
    /\ shown' = {}
    /\ call_hears' = IF KeepCallLatch THEN call_hears ELSE FALSE
    /\ call_deaf' \in BOOLEAN
    /\ UNCHANGED <<q, unread, streak, dead, orphan>>

Resume ==
    /\ ~live
    /\ live' = TRUE
    /\ UNCHANGED <<age, q, unread, streak, dead, shown, call_hears, call_deaf, orphan>>

Idle == UNCHANGED vars

Next ==
    \/ Start
    \/ GiveUp
    \/ Take(TRUE)
    \/ Take(FALSE)
    \/ CallHear
    \/ CallDrop
    \/ OrphanFinish
    \/ Pause
    \/ Resume
    \/ Idle

Spec == Init /\ [][Next]_vars

Bounded == unread + Len(q) + orphan <= Cap
NoStaleAudio == \A g \in shown : g = age
StreakExact == unread = streak
AliveWhileReadable == dead => streak >= Cap
FallbackReady == ~(live /\ call_deaf /\ call_hears)
=============================================================================
