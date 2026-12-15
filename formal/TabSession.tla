---------------------------- MODULE TabSession ----------------------------
EXTENDS Naturals, FiniteSets
\* A generation identifies a tab's live connection. A single slow media
\* transfer may coexist with a poll. A ping outlives the final read.
CONSTANTS ForgetProbe, TwoMedia, AcceptOld
VARIABLES phase, epoch, media, poll, timer, delivered, seen, pending
vars == <<phase,epoch,media,poll,timer,delivered,seen,pending>>
Init == /\ phase = "open" /\ epoch = 1 /\ media = {} /\ poll = FALSE /\ timer = FALSE
        /\ delivered = 0 /\ seen = 0 /\ pending = {}
Live == phase \in {"open","probing"}
Ask ==
    /\ Live /\ ~poll /\ seen < 2 /\ epoch \notin pending /\ poll' = TRUE /\ pending' = pending \cup {epoch}
    /\ UNCHANGED <<phase,epoch,media,timer,delivered,seen>>
Cancel ==
    /\ poll /\ poll' = FALSE /\ timer' = (timer /\ ~ForgetProbe)
    /\ UNCHANGED <<phase,epoch,media,delivered,seen,pending>>
Media(i) ==
    /\ Live /\ (media = {} \/ TwoMedia \/ i \in media)
    /\ media' = IF i \in media THEN media \ {i} ELSE media \cup {i}
    /\ UNCHANGED <<phase,epoch,poll,timer,delivered,seen,pending>>
Wake ==
    /\ phase = "open" /\ phase' = "probing" /\ timer' = TRUE
    /\ UNCHANGED <<epoch,media,poll,delivered,seen,pending>>
Pong ==
    /\ phase = "probing" /\ phase' = "open" /\ timer' = FALSE
    /\ UNCHANGED <<epoch,media,poll,delivered,seen,pending>>
Leave ==
    /\ Live /\ phase' \in {"lost","revoked"} /\ timer' = FALSE
    /\ media' = {} /\ poll' = FALSE
    /\ UNCHANGED <<epoch,delivered,seen,pending>>
Resume ==
    /\ phase = "lost" /\ epoch = 1 /\ epoch' = 2 /\ phase' = "open"
    /\ UNCHANGED <<media,poll,timer,delivered,seen,pending>>
Reply(i) ==
    /\ i \in pending /\ pending' = pending \ {i}
    /\ delivered' = IF (Live /\ poll /\ i = epoch) \/ AcceptOld THEN i ELSE 0
    /\ seen' = IF delivered' > 0 THEN seen + 1 ELSE seen
    /\ poll' = (poll /\ i # epoch) /\ UNCHANGED <<phase,epoch,media,timer>>
Receive == \E i \in pending : Reply(i)
Rest == ~Live /\ UNCHANGED vars
Next == Ask \/ Cancel \/ Wake \/ Pong \/ Leave \/ Resume \/ Receive \/ Rest
        \/ (\E i \in {1,2}: Media(i))
Spec == Init /\ [][Next]_vars /\ WF_vars(Pong \/ Leave)
Watched == timer = (phase = "probing")
Capacity == Cardinality(media) <= 1
Owned == /\ (~Live => media = {} /\ ~poll /\ ~timer)
         /\ (poll => epoch \in pending)
RetainsCursor == [][epoch # epoch' => seen' = seen]_vars
Current == [][seen' # seen => Live /\ poll /\ delivered' = epoch]_vars
Retired == (phase = "probing") ~> (phase # "probing")
=============================================================================
