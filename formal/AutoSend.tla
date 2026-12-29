----------------------------- MODULE AutoSend -----------------------------
EXTENDS Naturals
CONSTANTS Words, ForgetBegun, SendSpeaking, DropRefused, SkipStopped, CloseSpoken, StayOpen,
          OneStopped, DropSwitched
VARIABLES said, here, flying, waiting, got, resting, refused, held, open
vars == <<said,here,flying,waiting,got,resting,refused,held,open>>
Init == /\ said = 0 /\ here = 0 /\ flying = 0 /\ waiting = 0 /\ got = 0
        /\ resting = FALSE /\ refused = FALSE /\ held = 0 /\ open = FALSE
Speak == /\ said < Words /\ said' = said+1 /\ here' = here+1 /\ resting' = FALSE
         /\ open' = TRUE /\ UNCHANGED <<flying,waiting,got,refused,held>>
Rest == /\ ~resting /\ here > 0 /\ resting' = TRUE
        /\ UNCHANGED <<said,here,flying,waiting,got,refused,held,open>>
Stop == /\ here > 0 /\ held' = IF OneStopped /\ held > 0 THEN held ELSE held+here
        /\ here' = 0 /\ resting' = TRUE /\ open' = FALSE
        /\ UNCHANGED <<said,flying,waiting,got,refused>>
Switch == /\ here > 0 /\ held' = IF DropSwitched THEN held ELSE held+here
          /\ here' = 0 /\ resting' = TRUE
          /\ open' = TRUE
          /\ UNCHANGED <<said,flying,waiting,got,refused>>
Go == /\ here > 0 /\ flying = 0 /\ (resting \/ SendSpeaking) /\ (held = 0 \/ SkipStopped)
      /\ flying' = here /\ here' = 0 /\ open' = StayOpen
      /\ UNCHANGED <<said,waiting,got,resting,refused,held>>
GoStopped == /\ held > 0 /\ flying = 0 /\ resting /\ flying' = held /\ held' = 0
             /\ UNCHANGED <<said,here,waiting,got,resting,refused,open>>
Close == /\ (here = 0 \/ CloseSpoken) /\ here' = 0 /\ open' = FALSE
         /\ UNCHANGED <<said,flying,waiting,got,resting,refused,held>>
Land == /\ flying > 0 /\ got' = got+flying /\ flying' = 0
        /\ here' = IF ForgetBegun THEN 0 ELSE here
        /\ UNCHANGED <<said,waiting,resting,refused,held,open>>
Refuse == /\ flying > 0 /\ ~refused /\ refused' = TRUE /\ flying' = 0
          /\ waiting' = IF DropRefused THEN waiting ELSE waiting+flying
          /\ UNCHANGED <<said,here,got,resting,held,open>>
Press == /\ waiting > 0 /\ got' = got+waiting /\ waiting' = 0
         /\ UNCHANGED <<said,here,flying,resting,refused,held,open>>
Done == got = Words /\ UNCHANGED vars
Next == Speak \/ Rest \/ Stop \/ Switch \/ Go \/ GoStopped \/ Close \/ Land \/ Refuse \/ Press \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Rest) /\ WF_vars(Go) /\ WF_vars(GoStopped)
        /\ WF_vars(Land) /\ WF_vars(Press)
NothingLost == said = here+held+flying+waiting+got
Rested == [][flying' > flying => resting]_vars
Stops == [][(flying = 0 /\ flying' > 0 /\ held' = held) => ~open']_vars
First == [][(flying = 0 /\ flying' > 0) => held' = 0]_vars
Arrives == (said = Words) ~> (got = Words)
=============================================================================
