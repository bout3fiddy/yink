----------------------------- MODULE Ear -----------------------------
EXTENDS Naturals, Sequences
\* Two chat instances, even on the same board. The order tells which chat is on
\* top, never which chat a microphone belongs to. One bit distinguishes a new
\* recording from a replacement microphone on the same recording.
CONSTANTS KeepSpeech, SharedWake, SharedLoud, TopTaps,
          KeepTimer, LateOpen, LateGrant, LateAnswer
VARIABLES stack, paused, take, levels, held, wakes, recording, timers,
          mending, asking, hidden, late
resources == <<stack, paused, take, levels, held, wakes, recording, timers, mending, asking>>
vars == <<resources, hidden, late>>
Chats == {"board", "sheet"}
Live == {stack[i] : i \in 1..Len(stack)}
Top == stack[Len(stack)]
Open == Live \ mending
None == [c \in Chats |-> "none"]
Init ==
    /\ stack = <<>> /\ paused = {} /\ take = [c \in Chats |-> FALSE]
    /\ levels = [c \in Chats |-> <<>>] /\ held = None
    /\ wakes = {} /\ recording = {} /\ timers = {}
    /\ mending = {} /\ asking = {} /\ hidden = FALSE /\ late = <<>>

\* A press, or an explicit resume. Closing a paused chat also retires its right to resume.
Tap(c) ==
    /\ c \notin Live /\ ~hidden
    /\ stack' = Append(stack, c) /\ paused' = paused \ {c}
    /\ timers' = timers \cup {c} /\ recording' = recording \cup {c}
    /\ wakes' = IF SharedWake THEN {c} ELSE wakes \cup {c}
    /\ levels' = [levels EXCEPT ![c] = <<c, take[c]>>]
    /\ UNCHANGED <<take, held, mending, asking, hidden, late>>

\* Observe one outstanding callback across any number of turns, including
\* reopening at the same address. It carries the identity of the old run.
Retire(c) ==
    LET kind == IF c \in asking THEN "grant" ELSE IF c \in mending THEN "wait" ELSE "answer"
    IN late' \in {late, <<c, kind>>}

Retap(c) ==
    /\ c \in Open /\ ~hidden /\ Retire(c)
    /\ take' = [take EXCEPT ![c] = ~@]
    /\ levels' = [levels EXCEPT ![IF TopTaps THEN Top ELSE c] = <<c, take'[c]>>]
    /\ held' = [held EXCEPT ![c] = "none"]
    /\ UNCHANGED <<stack, paused, wakes, recording, timers, mending, asking, hidden>>

Say(c) == /\ c \in Open /\ held' = [held EXCEPT ![c] = c]
          /\ UNCHANGED <<stack, paused, take, levels, wakes, recording, timers,
                         mending, asking, hidden, late>>
Send(c) == /\ held[c] # "none" /\ held' = [held EXCEPT ![c] = "none"]
           /\ UNCHANGED <<stack, paused, take, levels, wakes, recording, timers,
                          mending, asking, hidden, late>>

\* Stop the old device before the rest. The spoken clock is stopped during
\* the rest too. Only the chat's own continued permission allows a request.
Swap(c) ==
    /\ c \in Open /\ ~hidden /\ mending' = mending \cup {c}
    /\ recording' = recording \ {c} /\ wakes' = wakes \ {c}
    /\ UNCHANGED <<stack, paused, take, levels, held, timers, asking, hidden, late>>
Ask(c) ==
    /\ c \in (mending \ asking) /\ ~hidden /\ asking' = asking \cup {c}
    /\ UNCHANGED <<stack, paused, take, levels, held, wakes, recording, timers,
                   mending, hidden, late>>
Grant(c) ==
    /\ c \in asking /\ asking' = asking \ {c}
    /\ IF hidden THEN UNCHANGED <<mending, recording, wakes>>
       ELSE /\ mending' = mending \ {c} /\ recording' = recording \cup {c}
            /\ wakes' = wakes \cup {c}
    /\ UNCHANGED <<stack, paused, take, levels, held, timers, hidden, late>>

Leave(c, pause) ==
    /\ c \in Live /\ Retire(c)
    /\ stack' = SelectSeq(stack, LAMBDA chat : chat # c)
    /\ paused' = IF pause THEN paused \cup {c} ELSE paused
    /\ timers' = IF KeepTimer THEN timers ELSE timers \ {c}
    /\ recording' = recording \ {c} /\ wakes' = IF SharedWake THEN {} ELSE wakes \ {c}
    /\ mending' = mending \ {c} /\ asking' = asking \ {c}
    /\ LET survivor == IF stack' = <<>> THEN c ELSE stack'[Len(stack')]
           speech == [held EXCEPT ![c] = "none"]
           buffers == [levels EXCEPT ![c] = <<>>]
       IN /\ held' = IF KeepSpeech THEN [speech EXCEPT ![survivor] = held[c]] ELSE speech
          /\ levels' = IF SharedLoud THEN [buffers EXCEPT ![survivor] = levels[c]] ELSE buffers
    /\ UNCHANGED <<take, hidden>>
ClosePaused(c) ==
    /\ c \in paused /\ paused' = paused \ {c}
    /\ UNCHANGED <<stack, take, levels, held, wakes, recording, timers,
                   mending, asking, hidden, late>>

Late ==
    /\ late # <<>> /\ late' = <<>> /\ UNCHANGED hidden
    /\ LET c == late[1] IN
       /\ asking' = IF LateOpen /\ late[2] = "wait" /\ c \in paused
                    THEN asking \cup {c} ELSE asking
       /\ recording' = IF LateGrant /\ late[2] = "grant" /\ c \notin Live
                       THEN recording \cup {c} ELSE recording
       /\ held' = IF LateAnswer /\ late[2] = "answer" /\ c \in Open
                  THEN [held EXCEPT ![c] = c] ELSE held
    /\ UNCHANGED <<stack, paused, take, levels, timers, wakes, mending>>

Next == \/ \E c \in Chats : Tap(c) \/ Retap(c) \/ Say(c) \/ Send(c) \/ Swap(c)
                            \/ Ask(c) \/ Grant(c) \/ Leave(c, TRUE) \/ Leave(c, FALSE)
                            \/ ClosePaused(c)
        \/ Late
        \/ hidden' = ~hidden /\ UNCHANGED <<resources, late>>
Spec == Init /\ [][Next]_vars

OwnSpeech == \A c \in Chats : held[c] = "none" \/ (c \in Live /\ held[c] = c)
Wakeable == wakes = Open
Audible == \A c \in Chats : levels[c] = IF c \in Live THEN <<c, take[c]>> ELSE <<>>
Together == timers = Live /\ recording = Open /\ paused \cap Live = {}
Allowed == asking \subseteq mending /\ mending \subseteq Live
Visible == [][hidden => asking' \subseteq asking /\ recording' \subseteq recording]_vars
Retired == [][late # <<>> /\ late' = <<>> => UNCHANGED resources]_vars
Survives == [][Len(stack') < Len(stack) =>
    \A c \in Live' : held'[c] = held[c] /\ levels'[c] = levels[c]]_vars
=============================================================================
