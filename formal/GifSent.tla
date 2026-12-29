---------------------------- MODULE GifSent ----------------------------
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
Other == /\ mac' = {"other"} /\ mac # mac' /\ UNCHANGED <<asked,message,form,taken>>
Press == /\ message = "held" /\ asked # "no" /\ message' = "sending"
         /\ UNCHANGED <<mac,asked,form,taken>>
Go == /\ message = "sending" /\ form = "none" /\ (asked # "going" \/ NameUnsure)
      /\ form' = IF asked = "yes" \/ NameUnsure THEN "name" ELSE "whole"
      /\ UNCHANGED <<mac,asked,message,taken>>
Take(p) == /\ taken' = IF taken = <<>> \/ TakeTwice THEN Append(taken, p) ELSE taken
Arrive == /\ message = "sending" /\ form # "none" /\ Len(taken) < 3
          /\ \/ form = "whole" /\ Take("own")
             \/ form = "name" /\ "own" \in mac /\ Take("own")
          /\ message' \in {"sending", "sent"} /\ UNCHANGED <<mac,asked,form>>
Gone == /\ message = "sending" /\ form = "name" /\ "own" \notin mac /\ ~NoFallback
        /\ form' = "whole" /\ UNCHANGED <<mac,asked,message,taken>>
Next == Ask \/ Told \/ Lost \/ Other \/ Press \/ Go \/ Arrive \/ Gone
Fair == WF_vars(Told \/ Lost) /\ WF_vars(Go) /\ WF_vars(Gone)
        /\ SF_vars(Arrive /\ message' = "sent")
Spec == Init /\ [][Next]_vars /\ Fair
Own == \A at \in 1..Len(taken): taken[at] = "own"
Once == Len(taken) <= 1
Sure == form = "name" => asked = "yes"
Ends == (message = "sending") ~> (message = "sent")
=============================================================================
