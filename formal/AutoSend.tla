----------------------------- MODULE AutoSend -----------------------------
EXTENDS Naturals
\* What is said goes by itself once the voice rests, while the person may be
\* speaking again. Words begun during a send belong to the next message, and a
\* refused message waits for the Send that is there. A take stopped by hand is
\* held, its voice at rest, and goes by itself before what is said after it. So
\* is what the chat's microphone holds as a take begins: one of them records.
CONSTANTS Words, ForgetBegun, SendSpeaking, DropRefused, SkipStopped, CloseSpoken, ForgetLinger,
          OneStopped, DropSwitched
VARIABLES said, here, flying, waiting, got, resting, refused, held, linger
vars == <<said,here,flying,waiting,got,resting,refused,held,linger>>
Init == /\ said = 0 /\ here = 0 /\ flying = 0 /\ waiting = 0 /\ got = 0
        /\ resting = FALSE /\ refused = FALSE /\ held = 0 /\ linger = "none"
Speak == /\ said < Words /\ said' = said+1 /\ here' = here+1 /\ resting' = FALSE
         /\ UNCHANGED <<flying,waiting,got,refused,held,linger>>
Rest == /\ ~resting /\ here > 0 /\ resting' = TRUE
        /\ UNCHANGED <<said,here,flying,waiting,got,refused,held,linger>>
\* Stopped beside a take held already, both are held, and go in turn.
Stop == /\ here > 0 /\ held' = IF OneStopped /\ held > 0 THEN held ELSE held+here
        /\ here' = 0 /\ resting' = TRUE
        /\ UNCHANGED <<said,flying,waiting,got,refused,linger>>
\* A take begins while the chat records, or the chat while a take does.
Switch == /\ here > 0 /\ held' = IF DropSwitched THEN held ELSE held+here
          /\ here' = 0 /\ resting' = TRUE
          /\ linger' = IF linger = "owed" THEN "closed" ELSE linger
          /\ UNCHANGED <<said,flying,waiting,got,refused>>
Go == /\ here > 0 /\ flying = 0 /\ (resting \/ SendSpeaking) /\ (held = 0 \/ SkipStopped)
      /\ flying' = here /\ here' = 0 /\ linger' = "owed"
      /\ UNCHANGED <<said,waiting,got,resting,refused,held>>
GoStopped == /\ held > 0 /\ flying = 0 /\ resting /\ flying' = held /\ held' = 0
             /\ UNCHANGED <<said,here,waiting,got,resting,refused,linger>>
\* After a message the microphone closes once nothing more is said, throwing its
\* recording away: words said and not yet sent keep it, though none can go yet.
Close == /\ (here = 0 \/ CloseSpoken) /\ here' = 0 /\ linger' = "closed"
         /\ UNCHANGED <<said,flying,waiting,got,resting,refused,held>>
\* The recording is begun again after a message, away a while as the last is put
\* away: what the message owes it, a wait and then a close, is still owed.
Away == /\ linger = "owed" /\ linger' = IF ForgetLinger THEN "none" ELSE "owed"
        /\ UNCHANGED <<said,here,flying,waiting,got,resting,refused,held>>
Land == /\ flying > 0 /\ got' = got+flying /\ flying' = 0
        /\ here' = IF ForgetBegun THEN 0 ELSE here
        /\ UNCHANGED <<said,waiting,resting,refused,held,linger>>
Refuse == /\ flying > 0 /\ ~refused /\ refused' = TRUE /\ flying' = 0
          /\ waiting' = IF DropRefused THEN waiting ELSE waiting+flying
          /\ UNCHANGED <<said,here,got,resting,held,linger>>
Press == /\ waiting > 0 /\ got' = got+waiting /\ waiting' = 0
         /\ UNCHANGED <<said,here,flying,resting,refused,held,linger>>
Done == got = Words /\ UNCHANGED vars
Next == Speak \/ Rest \/ Stop \/ Switch \/ Go \/ GoStopped \/ Close \/ Away \/ Land \/ Refuse \/ Press \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Rest) /\ WF_vars(Go) /\ WF_vars(GoStopped)
        /\ WF_vars(Land) /\ WF_vars(Press)
NothingLost == said = here+held+flying+waiting+got
Rested == [][flying' > flying => resting]_vars
Lingers == [][linger = "owed" => linger' \in {"owed", "closed"}]_vars
First == [][(flying = 0 /\ flying' > 0) => held' = 0]_vars
Arrives == (said = Words) ~> (got = Words)
=============================================================================
