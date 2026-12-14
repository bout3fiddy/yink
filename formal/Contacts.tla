----------------------------- MODULE Contacts -----------------------------
EXTENDS Naturals
\* Touch-only device, then a Pencil is remembered. Explore contacts
\* interrupted by pinch, blur or release over a different control.
CONSTANTS InkOnPinch, Sticky, ForgetPen
VARIABLES pencil, tool, owner, focus, strokes, everPen
vars == <<pencil,tool,owner,focus,strokes,everPen>>
Init == /\ pencil = FALSE /\ tool = "select" /\ owner = "free"
        /\ focus = TRUE /\ strokes = 0 /\ everPen = FALSE
Tool == /\ owner = "free" /\ tool' \in {"select","draw","eraser","lasso"}
        /\ UNCHANGED <<pencil,owner,focus,strokes,everPen>>
Finger == /\ focus /\ owner = "free"
          /\ owner' = IF tool = "select" \/ pencil THEN "board" ELSE "finger"
          /\ UNCHANGED <<pencil,tool,focus,strokes,everPen>>
Pencil == /\ focus /\ owner = "free" /\ owner' = "pencil" /\ pencil' = TRUE /\ everPen' = TRUE
          /\ UNCHANGED <<tool,focus,strokes>>
Pinch == /\ owner \in {"board","finger"} /\ owner' = "pinch"
         /\ UNCHANGED <<tool,focus,pencil,strokes,everPen>>
Release == /\ owner # "free" /\ owner' = "free"
           /\ LET marks == owner \in {"finger","pencil"} \/ (InkOnPinch /\ owner = "pinch")
              IN strokes' = IF marks /\ tool = "draw" THEN 1-strokes ELSE strokes
           /\ UNCHANGED <<tool,focus,pencil,everPen>>
Blur == /\ focus /\ focus' = FALSE /\ owner' = IF Sticky THEN owner ELSE "free"
        /\ UNCHANGED <<tool,pencil,strokes,everPen>>
Return == /\ ~focus /\ focus' = TRUE /\ pencil' = (pencil /\ ~ForgetPen)
          /\ UNCHANGED <<tool,owner,strokes,everPen>>
Next == Tool \/ Finger \/ Pencil \/ Pinch \/ Release \/ Blur \/ Return
Spec == Init /\ [][Next]_vars
Released == ~focus => owner = "free"
PenWins == everPen => pencil /\ owner # "finger"
NoGhostInk == [][strokes # strokes' => owner \in {"finger","pencil"} /\ tool = "draw"]_vars
=============================================================================
