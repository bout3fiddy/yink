-------------------------- MODULE VoiceMeter --------------------------
EXTENDS Naturals, Sequences
\* Bounded in-flight recorder clip sampling and WebRTC fallback latch across
\* pauses (src/client/voice_heard.ts). At most Cap clips may be unreadable or
\* in flight at once, audio from before a pause is never shown after it, every
\* finished clip updates the consecutive unreadable streak, and pausing clears
\* WebRTC's prior-hearing latch so a deaf resumed call path cannot suppress
\* recorder clips.
CONSTANTS Unbounded, KillAtCap, LeakPaused, IgnoreDiscarded, KeepCallLatch
VARIABLES live, age, q, unread, streak, dead, shown, call_hears, call_deaf
vars == <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf>>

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

Start ==
    /\ ~dead
    /\ live
    /\ IF Unbounded THEN Len(q) <= Cap ELSE unread + Len(q) < Cap
    /\ q' = Append(q, age)
    /\ UNCHANGED <<live, age, unread, streak, dead, shown, call_hears, call_deaf>>

GiveUp ==
    /\ ~dead
    /\ IF KillAtCap THEN unread + Len(q) >= Cap ELSE unread >= Cap
    /\ dead' = TRUE
    /\ UNCHANGED <<live, age, q, unread, streak, shown, call_hears, call_deaf>>

Take(ok) ==
    /\ Len(q) > 0
    /\ LET made == Head(q)
           stale == made # age
       IN /\ q' = Tail(q)
          /\ streak' = IF ok THEN 0 ELSE IF streak < Cap THEN streak + 1 ELSE Cap
          /\ unread' = IF IgnoreDiscarded /\ stale THEN unread
                       ELSE IF ok THEN 0 ELSE unread + 1
          /\ shown' = IF ok /\ (LeakPaused \/ ~stale) THEN shown \cup {made} ELSE shown
          /\ UNCHANGED <<live, age, dead, call_hears, call_deaf>>

CallHear ==
    /\ live
    /\ ~call_deaf
    /\ ~call_hears
    /\ call_hears' = TRUE
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_deaf>>

Pause ==
    /\ live
    /\ age < MaxAge
    /\ live' = FALSE
    /\ age' = age + 1
    /\ shown' = {}
    /\ call_hears' = IF KeepCallLatch THEN call_hears ELSE FALSE
    /\ call_deaf' \in BOOLEAN
    /\ UNCHANGED <<q, unread, streak, dead>>

Resume ==
    /\ ~live
    /\ live' = TRUE
    /\ UNCHANGED <<age, q, unread, streak, dead, shown, call_hears, call_deaf>>

Idle == UNCHANGED vars

Next ==
    \/ Start
    \/ GiveUp
    \/ Take(TRUE)
    \/ Take(FALSE)
    \/ CallHear
    \/ Pause
    \/ Resume
    \/ Idle

Spec == Init /\ [][Next]_vars

Bounded == unread + Len(q) <= Cap
NoStaleAudio == \A g \in shown : g = age
StreakExact == unread = streak
AliveWhileReadable == dead => streak >= Cap
FallbackReady == ~(live /\ call_deaf /\ call_hears)
=============================================================================
