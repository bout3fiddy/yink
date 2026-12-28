---------------------------- MODULE GifWords ----------------------------
\* What a GIF shows, in words, for the agent it is sent to. The page gives the
\* Mac a few frames of each GIF it holds, and the Mac's model says what it sees:
\* soon, late, or never. A message with GIFs waits a little for words on their
\* way, then goes without them. Words are only ever told of their own picture.
EXTENDS Naturals, FiniteSets
CONSTANTS Pictures, WaitsForever, TellsNewest
VARIABLES words, carried, message, tired, newest, told
vars == <<words,carried,message,tired,newest,told>>
Init == /\ words = [p \in Pictures |-> "none"] /\ carried = {} /\ message = "held"
        /\ tired = FALSE /\ newest = 0 /\ told = {}
Hold(p) == /\ message = "held" /\ p \notin carried /\ carried' = carried \cup {p}
           /\ UNCHANGED <<words,message,tired,newest,told>>
\* The page asks for words of what it holds; an ask may also be lost on the way.
Ask(p) == /\ p \in carried /\ words[p] = "none" /\ words' = [words EXCEPT ![p] = "asked"]
          /\ UNCHANGED <<carried,message,tired,newest,told>>
Say(p) == /\ words[p] = "asked" /\ words' = [words EXCEPT ![p] = "known"] /\ newest' = p
          /\ UNCHANGED <<carried,message,tired,told>>
Fail(p) == /\ words[p] = "asked" /\ words' = [words EXCEPT ![p] = "lost"]
           /\ UNCHANGED <<carried,message,tired,newest,told>>
Send == /\ message = "held" /\ carried # {} /\ message' = "waiting"
        /\ UNCHANGED <<words,carried,tired,newest,told>>
Tire == /\ message = "waiting" /\ ~WaitsForever /\ ~tired /\ tired' = TRUE
        /\ UNCHANGED <<words,carried,message,newest,told>>
Queue == /\ message = "waiting" /\ (tired \/ \A p \in carried: words[p] # "asked")
         /\ message' = "queued" /\ UNCHANGED <<words,carried,tired,newest,told>>
\* An agent may be handed the message again: it is told what is known by then.
Tell == /\ message = "queued"
        /\ told' = {<<p, IF TellsNewest THEN newest ELSE p>> :
                      p \in {q \in carried: words[q] = "known"}}
        /\ UNCHANGED <<words,carried,message,tired,newest>>
Next == Send \/ Tire \/ Queue \/ Tell \/ \E p \in Pictures: Hold(p) \/ Ask(p) \/ Say(p) \/ Fail(p)
Spec == Init /\ [][Next]_vars /\ WF_vars(Tire) /\ WF_vars(Queue)
\* Words are told of the picture they were said of, and of no other.
Own == \A one \in told: one[1] = one[2]
\* A model that never answers holds no message back.
Goes == (message = "waiting") ~> (message = "queued")
=============================================================================
