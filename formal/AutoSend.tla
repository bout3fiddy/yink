----------------------------- MODULE AutoSend -----------------------------
EXTENDS Naturals
\* What is said goes by itself once the voice rests, while the person may be
\* speaking again. Words begun during a send belong to the next message, and a
\* refused message waits for the Send that is there. A take stopped by hand is
\* held, its voice at rest, and goes by itself before what is said after it.
CONSTANTS Words, ForgetBegun, SendSpeaking, DropRefused, SkipStopped, CloseSpoken
VARIABLES said, here, flying, waiting, got, resting, refused, held
vars == <<said,here,flying,waiting,got,resting,refused,held>>
Init == /\ said = 0 /\ here = 0 /\ flying = 0 /\ waiting = 0 /\ got = 0
        /\ resting = FALSE /\ refused = FALSE /\ held = 0
Speak == /\ said < Words /\ said' = said+1 /\ here' = here+1 /\ resting' = FALSE
         /\ UNCHANGED <<flying,waiting,got,refused,held>>
Rest == /\ ~resting /\ here > 0 /\ resting' = TRUE
        /\ UNCHANGED <<said,here,flying,waiting,got,refused,held>>
Stop == /\ here > 0 /\ held = 0 /\ held' = here /\ here' = 0 /\ resting' = TRUE
        /\ UNCHANGED <<said,flying,waiting,got,refused>>
Go == /\ here > 0 /\ flying = 0 /\ (resting \/ SendSpeaking) /\ (held = 0 \/ SkipStopped)
      /\ flying' = here /\ here' = 0 /\ UNCHANGED <<said,waiting,got,resting,refused,held>>
GoStopped == /\ held > 0 /\ flying = 0 /\ resting /\ flying' = held /\ held' = 0
             /\ UNCHANGED <<said,here,waiting,got,resting,refused>>
\* After a message the microphone closes once nothing more is said, throwing its
\* recording away: words said and not yet sent keep it, though none can go yet.
Close == /\ (here = 0 \/ CloseSpoken) /\ here' = 0
         /\ UNCHANGED <<said,flying,waiting,got,resting,refused,held>>
Land == /\ flying > 0 /\ got' = got+flying /\ flying' = 0
        /\ here' = IF ForgetBegun THEN 0 ELSE here
        /\ UNCHANGED <<said,waiting,resting,refused,held>>
Refuse == /\ flying > 0 /\ ~refused /\ refused' = TRUE /\ flying' = 0
          /\ waiting' = IF DropRefused THEN waiting ELSE waiting+flying
          /\ UNCHANGED <<said,here,got,resting,held>>
Press == /\ waiting > 0 /\ got' = got+waiting /\ waiting' = 0
         /\ UNCHANGED <<said,here,flying,resting,refused,held>>
Done == got = Words /\ UNCHANGED vars
Next == Speak \/ Rest \/ Stop \/ Go \/ GoStopped \/ Close \/ Land \/ Refuse \/ Press \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Rest) /\ WF_vars(Go) /\ WF_vars(GoStopped)
        /\ WF_vars(Land) /\ WF_vars(Press)
NothingLost == said = here+held+flying+waiting+got
Rested == [][flying' > flying => resting]_vars
First == [][(flying = 0 /\ flying' > 0) => held' = 0]_vars
Arrives == (said = Words) ~> (got = Words)
=============================================================================
