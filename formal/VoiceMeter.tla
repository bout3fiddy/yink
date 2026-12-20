-------------------------- MODULE VoiceMeter --------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* Bounded in-flight recorder clip sampling, silence streak reset, and WebRTC
\* fallback latch across pauses, fallback restarts, and consecutive recordings
\* (src/client/voice_heard.ts, src/client/voice_record.ts). At most Cap clips
\* may be unreadable or in flight at once across live and retired recordings
\* (including uncancellable decoders left behind by recording stops, fallback
\* stops, or read timeouts), audio from before a pause is never shown after it,
\* every finished clip updates the consecutive unreadable streak, and pausing
\* clears both the silence streak and WebRTC's prior-hearing latch so a resumed
\* speaker starts with a fresh silence window and a deaf resumed call path
\* cannot suppress recorder clips.
CONSTANTS
    Unbounded, KillAtCap, LeakPaused, IgnoreDiscarded, KeepCallLatch,
    LeakOnStop, IgnoreOrphan, KeepSilence, FreshBudget
VARIABLES
    live, age, q, unread, streak, dead, shown, call_hears, call_deaf,
    orphan, own_orphan, leaked, silent
vars == <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf,
          orphan, own_orphan, leaked, silent>>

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
    /\ own_orphan = 0
    /\ leaked = 0
    /\ silent = 0

Start ==
    /\ ~dead
    /\ ~call_hears
    /\ live
    /\ IF Unbounded THEN Len(q) <= Cap
       ELSE IF IgnoreOrphan THEN unread + Len(q) < Cap
       ELSE unread + Len(q) + orphan < Cap
    /\ q' = Append(q, <<age, FALSE>>)
    /\ UNCHANGED <<live, age, unread, streak, dead, shown, call_hears, call_deaf,
                   orphan, own_orphan, leaked, silent>>

BeginDecode ==
    /\ \E i \in 1..Len(q) :
         /\ ~q[i][2]
         /\ q' = [q EXCEPT ![i][2] = TRUE]
    /\ UNCHANGED <<live, age, unread, streak, dead, shown, call_hears, call_deaf,
                   orphan, own_orphan, leaked, silent>>

GiveUp ==
    /\ ~dead
    /\ ~call_hears
    /\ IF KillAtCap THEN unread + Len(q) + orphan >= Cap ELSE unread >= Cap
    /\ dead' = TRUE
    /\ UNCHANGED <<live, age, q, unread, streak, shown, call_hears, call_deaf,
                   orphan, own_orphan, leaked, silent>>

Take(ok) ==
    /\ Len(q) > 0
    /\ LET made == Head(q)[1]
           stale == made # age
           reset == ok /\ ~(IgnoreDiscarded /\ stale)
       IN /\ q' = Tail(q)
          /\ streak' = IF ok THEN 0 ELSE IF streak < Cap THEN streak + 1 ELSE Cap
          /\ unread' = IF IgnoreDiscarded /\ stale THEN unread
                       ELSE IF ok THEN 0 ELSE unread + 1
          /\ orphan' = IF reset THEN orphan + own_orphan ELSE orphan
          /\ own_orphan' = IF reset THEN 0 ELSE own_orphan
          /\ shown' = IF ok /\ (LeakPaused \/ ~stale) THEN shown \cup {made} ELSE shown
          /\ silent' = IF ok /\ ~stale THEN 0 ELSE silent
          /\ UNCHANGED <<live, age, dead, call_hears, call_deaf, leaked>>

TakeTimeout ==
    /\ Len(q) > 0
    /\ Head(q)[2]
    /\ LET made == Head(q)[1]
           stale == made # age
           counted == ~(IgnoreDiscarded /\ stale)
       IN /\ q' = Tail(q)
          /\ streak' = IF streak < Cap THEN streak + 1 ELSE Cap
          /\ unread' = IF counted THEN unread + 1 ELSE unread
          /\ own_orphan' = IF counted THEN own_orphan + 1 ELSE own_orphan
          /\ orphan' = IF counted THEN orphan ELSE orphan + 1
          /\ UNCHANGED <<live, age, dead, shown, call_hears, call_deaf, leaked, silent>>

CallHear ==
    /\ live
    /\ ~call_deaf
    /\ ~call_hears
    /\ LET decs == Cardinality({ i \in 1..Len(q) : q[i][2] })
           recs == Len(q) - decs
       IN /\ call_hears' = TRUE
          /\ orphan' = orphan + own_orphan + decs
          /\ own_orphan' = 0
          /\ leaked' = IF LeakOnStop THEN leaked + recs ELSE leaked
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
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_deaf,
                   orphan, own_orphan, leaked, silent>>

OrphanFinish ==
    /\ orphan > 0
    /\ orphan' = orphan - 1
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf,
                   own_orphan, leaked, silent>>

OwnOrphanFinish ==
    /\ own_orphan > 0
    /\ own_orphan' = own_orphan - 1
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf,
                   orphan, leaked, silent>>

SilentTick ==
    /\ live
    /\ silent < 1
    /\ silent' = silent + 1
    /\ UNCHANGED <<live, age, q, unread, streak, dead, shown, call_hears, call_deaf,
                   orphan, own_orphan, leaked>>

Pause ==
    /\ live
    /\ age < MaxAge
    /\ live' = FALSE
    /\ age' = age + 1
    /\ shown' = {}
    /\ call_hears' = IF KeepCallLatch THEN call_hears ELSE FALSE
    /\ call_deaf' \in BOOLEAN
    /\ silent' = IF KeepSilence THEN silent ELSE 0
    /\ UNCHANGED <<q, unread, streak, dead, orphan, own_orphan, leaked>>

Resume ==
    /\ ~live
    /\ live' = TRUE
    /\ UNCHANGED <<age, q, unread, streak, dead, shown, call_hears, call_deaf,
                   orphan, own_orphan, leaked, silent>>

NewRecording ==
    /\ LET decs == Cardinality({ i \in 1..Len(q) : q[i][2] })
           recs == Len(q) - decs
           carried == orphan + own_orphan + decs
       IN /\ live' = TRUE
          /\ age' = 0
          /\ q' = <<>>
          /\ unread' = 0
          /\ streak' = 0
          /\ dead' = FALSE
          /\ shown' = {}
          /\ call_hears' = FALSE
          /\ call_deaf' = FALSE
          /\ silent' = 0
          /\ orphan' = IF FreshBudget THEN 0 ELSE carried
          /\ own_orphan' = 0
          /\ leaked' = leaked + (IF FreshBudget THEN carried ELSE 0)
                              + (IF LeakOnStop THEN recs ELSE 0)

Idle == UNCHANGED vars

Next ==
    \/ Start
    \/ BeginDecode
    \/ GiveUp
    \/ Take(TRUE)
    \/ Take(FALSE)
    \/ TakeTimeout
    \/ CallHear
    \/ CallDrop
    \/ OrphanFinish
    \/ OwnOrphanFinish
    \/ SilentTick
    \/ Pause
    \/ Resume
    \/ NewRecording
    \/ Idle

Spec == Init /\ [][Next]_vars

Bounded == unread + Len(q) + orphan + leaked <= Cap
DecodersBounded == Len(q) + orphan + own_orphan + leaked <= Cap
NoStaleAudio == \A g \in shown : g = age
StreakExact == unread = streak
AliveWhileReadable == dead => streak >= Cap
FallbackReady == ~(live /\ call_deaf /\ call_hears)
FreshSilence == ~live => silent = 0
=============================================================================
