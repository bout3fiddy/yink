----------------------------- MODULE Wake -----------------------------
EXTENDS Naturals
\* The receiver may still be working if its reply disappears. Keep the
\* durable attempt until the journal answers or proves no delivery occurred.
CONSTANTS ClearOnCrash, SendFirst, CountEarly, Limit, LateReply
VARIABLES event, attempt, dispatch, sent, success, retries
vars == <<event,attempt,dispatch,sent,success,retries>>
Init == /\ event = "fresh" /\ attempt = FALSE /\ dispatch = "idle"
        /\ sent = 0 /\ success = FALSE /\ retries = 0
Start == /\ dispatch = "idle" /\ event \in {"fresh","held"} /\ ~attempt
         /\ dispatch' = "intent" /\ attempt' = ~SendFirst
         /\ UNCHANGED <<event,sent,success,retries>>
Claim == /\ dispatch = "intent" /\ event' = "held" /\ dispatch' = "claimed"
         /\ UNCHANGED <<attempt,sent,success,retries>>
Send == /\ dispatch = "claimed" /\ sent' = sent+1 /\ dispatch' = "sent"
        /\ success' = CountEarly /\ UNCHANGED <<attempt,event,retries>>
NotStarted == /\ dispatch = "idle" /\ event = "fresh"
              /\ retries' = IF retries < Limit THEN retries+1 ELSE retries
              /\ UNCHANGED <<event,attempt,dispatch,sent,success>>
Stop == /\ event \in {"fresh","held"} /\ event' = "stopped"
        /\ dispatch' = IF dispatch = "sent" THEN "sent" ELSE "reopen"
        /\ UNCHANGED <<attempt,sent,success,retries>>
Reply == /\ dispatch = "sent" /\ dispatch' = "reopen"
         /\ event' = IF event = "stopped" /\ ~LateReply THEN event ELSE "updated"
         /\ UNCHANGED <<attempt,sent,success,retries>>
Crash == /\ dispatch' = "reopen" /\ UNCHANGED <<event,attempt,sent,success,retries>>
Recover == /\ dispatch = "reopen" /\ dispatch' = "idle"
           /\ attempt' = (attempt /\ event = "held" /\ ~ClearOnCrash)
           /\ success' = (event = "updated") /\ UNCHANGED <<event,sent,retries>>
Next == Stop \/ Start \/ Claim \/ Send \/ Reply \/ Crash \/ Recover \/ NotStarted
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover) /\ WF_vars(Reply)
Fenced == dispatch = "claimed" => attempt
AtMostOnce == sent <= 1
Evidence == success => event = "updated"
Bounded == retries <= Limit
Final == [][event = "stopped" => event' = "stopped"]_vars
Releases == (event = "stopped") ~> ~attempt
Settles == (event = "updated") ~> success
=============================================================================
