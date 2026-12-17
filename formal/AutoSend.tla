----------------------------- MODULE AutoSend -----------------------------
EXTENDS Naturals
\* What is said goes by itself once the voice rests, while the person may be
\* speaking again. Words begun during a send belong to the next message, and a
\* refused message waits for the Send that is there.
CONSTANTS Words, ForgetBegun, SendSpeaking, DropRefused
VARIABLES said, here, flying, waiting, got, resting, refused
vars == <<said,here,flying,waiting,got,resting,refused>>
Init == /\ said = 0 /\ here = 0 /\ flying = 0 /\ waiting = 0 /\ got = 0
        /\ resting = FALSE /\ refused = FALSE
Speak == /\ said < Words /\ said' = said+1 /\ here' = here+1 /\ resting' = FALSE
         /\ UNCHANGED <<flying,waiting,got,refused>>
Rest == /\ ~resting /\ here > 0 /\ resting' = TRUE
        /\ UNCHANGED <<said,here,flying,waiting,got,refused>>
Go == /\ here > 0 /\ flying = 0 /\ (resting \/ SendSpeaking)
      /\ flying' = here /\ here' = 0 /\ UNCHANGED <<said,waiting,got,resting,refused>>
Land == /\ flying > 0 /\ got' = got+flying /\ flying' = 0
        /\ here' = IF ForgetBegun THEN 0 ELSE here
        /\ UNCHANGED <<said,waiting,resting,refused>>
Refuse == /\ flying > 0 /\ ~refused /\ refused' = TRUE /\ flying' = 0
          /\ waiting' = IF DropRefused THEN waiting ELSE waiting+flying
          /\ UNCHANGED <<said,here,got,resting>>
Press == /\ waiting > 0 /\ got' = got+waiting /\ waiting' = 0
         /\ UNCHANGED <<said,here,flying,resting,refused>>
Done == got = Words /\ UNCHANGED vars
Next == Speak \/ Rest \/ Go \/ Land \/ Refuse \/ Press \/ Done
Spec == Init /\ [][Next]_vars /\ WF_vars(Rest) /\ WF_vars(Go) /\ WF_vars(Land) /\ WF_vars(Press)
NothingLost == said = here+flying+waiting+got
Rested == [][flying' > flying => resting]_vars
Arrives == (said = Words) ~> (got = Words)
=============================================================================
