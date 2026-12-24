---------------------------- MODULE HoldRecord ----------------------------
\* The microphone held: sound alone, from the hold to the lift, then it waits
\* to be sent. One button, one recording. The finger may lift before the
\* microphone opens, and the device may take the touch away while the finger
\* is still down, after which the page is told of no lift.
\* Slid left while held, it locks: the lift ends nothing, and a tap does.
CONSTANTS LiftEndsLocked, AutoSendsHeld, HearsHeld, StopOnCancel, LateMicrophone
VARIABLES finger, told, mic, kept, sent, heard, byhand, locked
vars == <<finger,told,mic,kept,sent,heard,byhand,locked>>
Init == /\ finger = "up" /\ told = TRUE /\ mic = "off"
        /\ kept = FALSE /\ sent = FALSE /\ heard = FALSE /\ byhand = FALSE
        /\ locked = FALSE
Hold == /\ finger = "up" /\ mic = "off" /\ ~sent /\ locked' = FALSE
        /\ finger' = "down" /\ told' = TRUE /\ mic' = "opening"
        /\ UNCHANGED <<kept,sent,heard,byhand>>
Open == /\ mic = "opening" /\ mic' = "on"
        /\ UNCHANGED <<finger,told,kept,sent,heard,byhand,locked>>
\* What was recorded is put with its chat. A microphone not yet open is let go.
Ended == /\ kept' = (kept \/ mic = "on")
         /\ mic' = IF mic = "opening" /\ LateMicrophone THEN "on" ELSE "off"
Slide == /\ finger = "down" /\ told /\ mic # "off" /\ ~locked /\ locked' = TRUE
         /\ UNCHANGED <<finger,told,mic,kept,sent,heard,byhand>>
Lift == /\ finger = "down" /\ finger' = "up"
        /\ IF told /\ mic # "off" /\ (~locked \/ LiftEndsLocked)
           THEN Ended ELSE UNCHANGED <<mic,kept>>
        /\ UNCHANGED <<told,sent,heard,byhand,locked>>
TakenAway == /\ finger = "down" /\ told /\ told' = FALSE
             /\ IF StopOnCancel THEN Ended ELSE UNCHANGED <<mic,kept>>
             /\ UNCHANGED <<finger,sent,heard,byhand,locked>>
\* A tap ends a recording whose lift was never told.
Tap == /\ finger = "up" /\ (~told \/ locked) /\ mic # "off" /\ Ended /\ locked' = FALSE
       /\ told' = TRUE /\ UNCHANGED <<finger,sent,heard,byhand>>
Send == /\ kept /\ ~sent /\ sent' = TRUE /\ byhand' = TRUE
        /\ UNCHANGED <<finger,told,mic,kept,heard,locked>>
AutoSend == /\ AutoSendsHeld /\ kept /\ ~sent /\ sent' = TRUE
            /\ UNCHANGED <<finger,told,mic,kept,heard,byhand,locked>>
Listen == /\ sent /\ HearsHeld /\ heard' = TRUE
          /\ UNCHANGED <<finger,told,mic,kept,sent,byhand,locked>>
Next == Hold \/ Open \/ Slide \/ Lift \/ TakenAway \/ Tap \/ Send \/ AutoSend \/ Listen
Spec == Init /\ [][Next]_vars
\* Once the lift is told, nothing records, unless it was locked.
Quiet == finger = "up" /\ told /\ ~locked => mic = "off"
\* A locked recording ends only by a tap, which unlocks it.
Stays == [][locked /\ locked' /\ mic # "off" => mic' # "off"]_vars
Unheard == ~heard
ByHand == sent => byhand
\* A recording never ends by itself under a finger that is down.
UnderFinger == [][finger = "down" /\ finger' = "down" /\ mic # "off" => mic' # "off"]_vars
=============================================================================
