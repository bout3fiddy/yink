----------------------------- MODULE Ear -----------------------------
EXTENDS Naturals, Sequences
\* The ear behind sending by itself (`auto_ear.ts`): a sheet's chat opens over
\* a board's, each with its microphone tapped, and the browser may suspend the
\* sound of any. Closing the chat on top leaves the one underneath as it was:
\* the speech held is the top chat's own, every tap still open can be woken,
\* and the loudness heard is the top chat's own recorder's. A chat's recorder
\* may begin again while another is open over it: its loudness is its own.
CONSTANTS KeepSpeech, SharedWake, SharedLoud, TopTaps
VARIABLES stack, held, wakes, loud
vars == <<stack, held, wakes, loud>>
Chats == {"board", "sheet"}
Open == {stack[i] : i \in 1..Len(stack)}
Top == stack[Len(stack)]
Init == stack = <<>> /\ held = "none" /\ wakes = {} /\ loud = "none"
Tap(c) == /\ c \notin Open /\ stack' = Append(stack, c) /\ held' = "none"
          /\ wakes' = IF SharedWake THEN {c} ELSE wakes \cup {c}
          /\ loud' = c
Retap(c) == /\ c \in Open /\ loud' = IF TopTaps THEN c ELSE loud
            /\ UNCHANGED <<stack, held, wakes>>
Say == /\ stack /= <<>> /\ held' = Top /\ UNCHANGED <<stack, wakes, loud>>
Send == /\ held /= "none" /\ held' = "none" /\ UNCHANGED <<stack, wakes, loud>>
Close == /\ stack /= <<>> /\ stack' = SubSeq(stack, 1, Len(stack) - 1)
         /\ held' = IF KeepSpeech THEN held ELSE "none"
         /\ wakes' = IF SharedWake THEN {} ELSE wakes \ {Top}
         /\ loud' = IF SharedLoud THEN loud
                    ELSE IF Len(stack) > 1 THEN stack[Len(stack) - 1] ELSE "none"
Next == (\E c \in Chats : Tap(c) \/ Retap(c)) \/ Say \/ Send \/ Close
Spec == Init /\ [][Next]_vars
OwnSpeech == held = "none" \/ (stack /= <<>> /\ held = Top)
Wakeable == wakes = Open
Audible == loud = IF stack = <<>> THEN "none" ELSE Top
=============================================================================
