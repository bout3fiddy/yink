----------------------------- MODULE Speech -----------------------------
EXTENDS Naturals
\* First audio piece through final transcript. A listener can join late or
\* reply to a partial delivery after the producer stopped. Restart loses leases.
CONSTANTS PartialFinal, KeepInterim, LeakAudio
VARIABLES phase, listening, audio, given, interim, said
vars == <<phase,listening,audio,given,interim,said>>
Empty == /\ phase = "none" /\ audio = FALSE /\ given = FALSE
         /\ interim = FALSE /\ said = "pending"
Init == Empty /\ listening = FALSE
Listen == /\ listening' = TRUE /\ given' = (phase = "closed")
          /\ UNCHANGED <<phase,audio,interim,said>>
Start == /\ phase = "none" /\ phase' = "open" /\ audio' = listening
         /\ UNCHANGED <<listening,given,interim,said>>
Stop == /\ phase = "open" /\ phase' = IF audio THEN "closed" ELSE "unheard"
        /\ said' = IF audio THEN "pending" ELSE ""
        /\ UNCHANGED <<listening,audio,given,interim>>
Finish(text) == /\ phase' = IF text = "" THEN "unheard" ELSE "heard"
                /\ audio' = LeakAudio /\ interim' = FALSE /\ given' = FALSE
                /\ said' = text /\ UNCHANGED listening
Partial == /\ audio
           /\ IF PartialFinal /\ phase = "closed" THEN Finish("guess")
              ELSE /\ interim' = TRUE /\ UNCHANGED <<phase,audio,listening,given,said>>
Whole == /\ given /\ Finish("complete")
Silence == /\ given /\ Finish("")
Restart == /\ listening' = FALSE /\ given' = FALSE /\ interim' = (KeepInterim /\ interim)
           /\ UNCHANGED <<phase,audio,said>>
Discard == /\ phase' = "none" /\ audio' = FALSE /\ given' = FALSE
           /\ interim' = FALSE /\ said' = "pending" /\ UNCHANGED listening
Next == Listen \/ Start \/ Stop \/ Partial \/ Whole \/ Silence \/ Restart \/ Discard
Spec == Init /\ [][Next]_vars
Words == said \in {"complete","pending",""} /\ ((phase = "heard") = (said = "complete"))
Privacy == /\ audio => phase \in {"open","closed"}
           /\ given => phase = "closed" /\ audio
           /\ interim => audio
Clears == [][Restart => ~interim']_vars
NoGuess == [][(phase = "open" /\ phase' = "closed") => said' = "pending"]_vars
=============================================================================
