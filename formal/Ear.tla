----------------------------- MODULE Ear -----------------------------
EXTENDS Naturals, Sequences
\* The ear behind sending by itself (`auto_ear.ts`): a sheet's chat opens over
\* a board's, each with its microphone tapped, and the browser may suspend the
\* sound of any. Closing the chat on top leaves the one underneath as it was:
\* the speech held is the top chat's own, and every tap still open can be woken.
CONSTANTS KeepSpeech, SharedWake
VARIABLES stack, held, wakes
vars == <<stack, held, wakes>>
Chats == {"board", "sheet"}
Open == {stack[i] : i \in 1..Len(stack)}
Top == stack[Len(stack)]
Init == stack = <<>> /\ held = "none" /\ wakes = {}
Tap(c) == /\ c \notin Open /\ stack' = Append(stack, c) /\ held' = "none"
          /\ wakes' = IF SharedWake THEN {c} ELSE wakes \cup {c}
Say == /\ stack /= <<>> /\ held' = Top /\ UNCHANGED <<stack, wakes>>
Send == /\ held /= "none" /\ held' = "none" /\ UNCHANGED <<stack, wakes>>
Close == /\ stack /= <<>> /\ stack' = SubSeq(stack, 1, Len(stack) - 1)
         /\ held' = IF KeepSpeech THEN held ELSE "none"
         /\ wakes' = IF SharedWake THEN {} ELSE wakes \ {Top}
Next == (\E c \in Chats : Tap(c)) \/ Say \/ Send \/ Close
Spec == Init /\ [][Next]_vars
OwnSpeech == held = "none" \/ (stack /= <<>> /\ held = Top)
Wakeable == wakes = Open
=============================================================================
