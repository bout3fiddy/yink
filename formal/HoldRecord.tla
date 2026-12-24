---------------------------- MODULE HoldRecord ----------------------------
\* The microphone flicked or held: sound alone, then it waits to be sent. One
\* button, one recording. A flick to the left asks for the microphone as the
\* finger lifts, and the recording is locked: only a tap ends it. Held still, it
\* asks under the finger and the lift ends it, unless it lifts from the left.
\* An iPhone takes the touch away as a microphone opens under it, and tells of no
\* lift: what is recording is locked then, so a tap always ends it. A pull that
\* is no flick records nothing.
CONSTANTS LiftEndsLocked, AutoSendsHeld, HearsHeld, StopOnCancel, LateMicrophone,
          OpensWhilePulled, CancelUnlocked
VARIABLES finger, told, pulled, mic, kept, sent, heard, byhand, locked
vars == <<finger,told,pulled,mic,kept,sent,heard,byhand,locked>>
Init == /\ finger = "up" /\ told = TRUE /\ pulled = FALSE /\ mic = "off"
        /\ kept = FALSE /\ sent = FALSE /\ heard = FALSE /\ byhand = FALSE
        /\ locked = FALSE
Press == /\ finger = "up" /\ mic = "off" /\ ~sent /\ locked' = FALSE
         /\ finger' = "down" /\ told' = TRUE /\ pulled' = FALSE
         /\ UNCHANGED <<mic,kept,sent,heard,byhand>>
\* The button goes with the finger. Nothing is recorded for that alone.
Pull == /\ finger = "down" /\ told /\ ~pulled /\ pulled' = TRUE
        /\ mic' = IF OpensWhilePulled /\ mic = "off" THEN "opening" ELSE mic
        /\ UNCHANGED <<finger,told,kept,sent,heard,byhand,locked>>
Back == /\ finger = "down" /\ told /\ pulled /\ pulled' = FALSE
        /\ UNCHANGED <<finger,told,mic,kept,sent,heard,byhand,locked>>
Hold == /\ finger = "down" /\ told /\ ~pulled /\ mic = "off" /\ mic' = "opening"
        /\ UNCHANGED <<finger,told,pulled,kept,sent,heard,byhand,locked>>
Open == /\ mic = "opening" /\ mic' = "on"
        /\ UNCHANGED <<finger,told,pulled,kept,sent,heard,byhand,locked>>
\* What was recorded is put with its chat. A microphone not yet open is let go.
Ended == /\ kept' = (kept \/ mic = "on")
         /\ mic' = IF mic = "opening" /\ LateMicrophone THEN "on" ELSE "off"
Lift == /\ finger = "down" /\ finger' = "up" /\ pulled' = FALSE
        /\ IF ~told THEN UNCHANGED <<mic,kept,locked>>
           ELSE IF pulled
           THEN /\ locked' = TRUE /\ mic' = IF mic = "off" THEN "opening" ELSE mic
                /\ UNCHANGED kept
           ELSE /\ UNCHANGED locked
                /\ IF mic # "off" THEN Ended ELSE UNCHANGED <<mic,kept>>
        /\ UNCHANGED <<told,sent,heard,byhand>>
TakenAway == /\ finger = "down" /\ told /\ told' = FALSE /\ pulled' = FALSE
             /\ locked' = (mic # "off" /\ ~StopOnCancel /\ ~CancelUnlocked)
             /\ IF StopOnCancel /\ mic # "off" THEN Ended ELSE UNCHANGED <<mic,kept>>
             /\ UNCHANGED <<finger,sent,heard,byhand>>
Tap == /\ finger = "up" /\ locked /\ mic # "off" /\ Ended /\ locked' = FALSE
       /\ told' = TRUE /\ UNCHANGED <<finger,pulled,sent,heard,byhand>>
\* A lift elsewhere, or anything but a tap, must leave a locked recording be.
Stray == /\ LiftEndsLocked /\ finger = "up" /\ locked /\ mic # "off" /\ Ended
         /\ UNCHANGED <<finger,told,pulled,sent,heard,byhand,locked>>
Send == /\ kept /\ ~sent /\ sent' = TRUE /\ byhand' = TRUE
        /\ UNCHANGED <<finger,told,pulled,mic,kept,heard,locked>>
AutoSend == /\ AutoSendsHeld /\ kept /\ ~sent /\ sent' = TRUE
            /\ UNCHANGED <<finger,told,pulled,mic,kept,heard,byhand,locked>>
Listen == /\ sent /\ HearsHeld /\ heard' = TRUE
          /\ UNCHANGED <<finger,told,pulled,mic,kept,sent,byhand,locked>>
Next == Press \/ Pull \/ Back \/ Hold \/ Open \/ Lift \/ TakenAway \/ Tap \/ Stray
        \/ Send \/ AutoSend \/ Listen
Spec == Init /\ [][Next]_vars
\* With no finger down, whatever records is locked: the button shows Stop, and a tap ends it.
Quiet == finger = "up" /\ mic # "off" => locked
\* So too once the device has taken the touch away under a finger still down.
Shown == ~told /\ mic # "off" => locked
\* A locked recording ends only by a tap, which unlocks it.
Stays == [][locked /\ locked' /\ mic # "off" => mic' # "off"]_vars
\* A pull asks for no microphone, or an iPhone takes the touch away in the middle of it.
Unbroken == [][~pulled /\ pulled' => mic' = mic]_vars
Unheard == ~heard
ByHand == sent => byhand
\* A recording never ends by itself under a finger that is down.
UnderFinger == [][finger = "down" /\ finger' = "down" /\ mic # "off" => mic' # "off"]_vars
=============================================================================
