-------------------------- MODULE VoiceMeter --------------------------
EXTENDS Naturals, Sequences
\* Bounded in-flight recorder clip sampling, silence streak reset, and WebRTC
\* fallback latch across pauses and fallback restarts (src/client/voice_heard.ts,
\* src/client/voice_record.ts). At most Cap clips may be unreadable or in flight
\* at once across live and retired fallback instances, audio from before a pause
\* is never shown after it, every finished clip updates the consecutive
\* unreadable streak, and pausing clears both the silence streak and WebRTC's
\* prior-hearing latch so a resumed speaker starts with a fresh silence window
\* and a deaf resumed call path cannot suppress recorder clips.
CONSTANTS
    Unbounded, KillAtCap, LeakPaused, IgnoreDiscarded, KeepCallLatch,
    LeakOnStop, KeepSilence
VARIABLES
    live, age, q, unread, streak, dead, shown, call_hears, call_deaf,
    orphan, silent
vars == <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf, orphan, silent>>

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
    /\ silent = 0

Start ==
    /\ ~dead
    /\ ~call_hears
    /\ live
    /\ IF Unbounded THEN Len(q) <= Cap ELSE unread + Len(q) < Cap
    /\ q' = Append(q, age)
    /\ UNCHANGED <<live, age, unread, streak, dead, shown, call_hears, call_deaf, orphan, silent>>

GiveUp ==
    /\ ~dead
    /\ ~call_hears
    /\ IF KillAtCap THEN unread + Len(q) >= Cap ELSE unread >= Cap
    /\ dead' = TRUE
    /\ UNCHANGED <<live, age, q, unread, streak, shown, call_hears, call_deaf, orphan, silent>>

Take(ok) ==
    /\ Len(q) > 0
    /\ LET made == Head(q)
           stale == made # age
       IN /\ q' = Tail(q)
          /\ streak' = IF ok THEN 0 ELSE IF streak < Cap THEN streak + 1 ELSE Cap
          /\ unread' = IF IgnoreDiscarded /\ stale THEN unread
                       ELSE IF ok THEN 0 ELSE unread + 1
          /\ shown' = IF ok /\ (LeakPaused \/ ~stale) THEN shown \cup {made} ELSE shown
          /\ silent' = IF ok /\ ~stale THEN 0 ELSE silent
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
    /\ silent' = 0
    /\ UNCHANGED <<live, age, shown, call_deaf>>

CallDrop ==
    /\ live
    /\ call_hears
    /\ call_hears' = FALSE
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_deaf, orphan, silent>>

OrphanFinish ==
    /\ orphan > 0
    /\ orphan' = orphan - 1
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf, silent>>

SilentTick ==
    /\ live
    /\ silent < 1
    /\ silent' = silent + 1
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf, orphan>>

Pause ==
    /\ live
    /\ age < MaxAge
    /\ live' = FALSE
    /\ age' = age + 1
    /\ shown' = {}
    /\ call_hears' = IF KeepCallLatch THEN call_hears ELSE FALSE
    /\ call_deaf' \in BOOLEAN
    /\ silent' = IF KeepSilence THEN silent ELSE 0
    /\ UNCHANGED <<q, unread, streak, dead, orphan>>

Resume ==
    /\ ~live
    /\ live' = TRUE
    /\ UNCHANGED <<age, q, unread, streak, dead, shown, call_hears, call_deaf, orphan, silent>>

Idle == UNCHANGED vars

Next ==
    \/ Start
    \/ GiveUp
    \/ Take(TRUE)
    \/ Take(FALSE)
    \/ CallHear
    \/ CallDrop
    \/ OrphanFinish
    \/ SilentTick
    \/ Pause
    \/ Resume
    \/ Idle

Spec == Init /\ [][Next]_vars

Bounded == unread + Len(q) + orphan <= Cap
NoStaleAudio == \A g \in shown : g = age
StreakExact == unread = streak
AliveWhileReadable == dead => streak >= Cap
FallbackReady == ~(live /\ call_deaf /\ call_hears)
FreshSilence == ~live => silent = 0
=============================================================================
