---------------------------- MODULE GifSent ----------------------------
\* A GIF sent by name. Chosen, one of the person's own goes to the Mac once, as
\* the picture of its frames. The message then only names it. The Mac keeps
\* a few and may forget one, or be started again: the message is then sent whole.
\* It is taken once, with the picture the person chose, and every send ends.
EXTENDS Naturals, Sequences
CONSTANTS NoFallback, NameUnsure, TakeTwice
VARIABLES mac, asked, message, form, taken
vars == <<mac,asked,message,form,taken>>
Pictures == {"own", "other"}
Init == /\ mac = {} /\ asked = "no" /\ message = "held" /\ form = "none" /\ taken = <<>>
Ask == /\ asked = "no" /\ asked' = "going" /\ UNCHANGED <<mac,message,form,taken>>
Told == /\ asked = "going" /\ asked' = "yes" /\ mac' = mac \cup {"own"}
        /\ UNCHANGED <<message,form,taken>>
Lost == /\ asked = "going" /\ asked' = "failed" /\ UNCHANGED <<mac,message,form,taken>>
\* Another device holds one of its own, and the Mac lets the oldest go.
Other == /\ mac' = {"other"} /\ mac # mac' /\ UNCHANGED <<asked,message,form,taken>>
Press == /\ message = "held" /\ asked # "no" /\ message' = "sending"
         /\ UNCHANGED <<mac,asked,form,taken>>
\* It is named only once the Mac is known to have had it.
Go == /\ message = "sending" /\ form = "none" /\ (asked # "going" \/ NameUnsure)
      /\ form' = IF asked = "yes" \/ NameUnsure THEN "name" ELSE "whole"
      /\ UNCHANGED <<mac,asked,message,taken>>
Take(p) == /\ taken' = IF taken = <<>> \/ TakeTwice THEN Append(taken, p) ELSE taken
Arrive == /\ message = "sending" /\ form # "none" /\ Len(taken) < 3
          /\ \/ form = "whole" /\ Take("own")
             \/ form = "name" /\ "own" \in mac /\ Take("own")
          /\ message' \in {"sending", "sent"} /\ UNCHANGED <<mac,asked,form>>
\* The receipt is lost, or the Mac no longer has it: the same request goes again.
Gone == /\ message = "sending" /\ form = "name" /\ "own" \notin mac /\ ~NoFallback
        /\ form' = "whole" /\ UNCHANGED <<mac,asked,message,taken>>
Next == Ask \/ Told \/ Lost \/ Other \/ Press \/ Go \/ Arrive \/ Gone
Fair == WF_vars(Told \/ Lost) /\ WF_vars(Go) /\ WF_vars(Gone)
        /\ SF_vars(Arrive /\ message' = "sent")
Spec == Init /\ [][Next]_vars /\ Fair
Own == \A at \in 1..Len(taken): taken[at] = "own"
Once == Len(taken) <= 1
\* A name goes only after the Mac had the picture.
Sure == form = "name" => asked = "yes"
Ends == (message = "sending") ~> (message = "sent")
=============================================================================
