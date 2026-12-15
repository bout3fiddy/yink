------------------------------- MODULE Join ------------------------------
EXTENDS Naturals
\* The tab retains at most one abstract entry here. Neither a pending offer
\* nor a complete saved drawing can independently authorize a new visit.
CONSTANTS EarlyReply, RepeatJoin, SkipMatch
VARIABLES phase, saved, current, match, permitted, sent, mode, shown
vars == <<phase, saved, current, match, permitted, sent, mode, shown>>
Init == /\ phase = "first" /\ saved = FALSE /\ current = TRUE
        /\ match = TRUE /\ permitted = FALSE /\ sent = 0 /\ mode = "plain"
        /\ shown = "nothing"
Leave == /\ phase = "first" /\ phase' = "away" /\ saved' \in BOOLEAN
         /\ UNCHANGED <<current, match, permitted, sent, mode, shown>>
Change == /\ phase \in {"away","waiting"} /\ match' = FALSE
          /\ UNCHANGED <<phase, saved, current, permitted, sent, mode, shown>>
Ask == /\ phase = "away" /\ mode' \in {"plain","together"}
       /\ phase' = "waiting"
       /\ UNCHANGED <<saved, current, match, permitted, sent, shown>>
Accept == /\ phase = "waiting" /\ phase' = "accepted" /\ permitted' = TRUE
          /\ sent' = IF mode = "together" THEN 1 ELSE 0
          /\ UNCHANGED <<saved, current, match, mode, shown>>
Cancel == /\ phase \in {"waiting","accepted","reading"}
          /\ phase' = "closed" /\ current' = FALSE
          /\ UNCHANGED <<saved, match, permitted, sent, mode, shown>>
Open == /\ phase = "accepted" /\ phase' = "reading"
        /\ sent' = IF mode = "plain" \/ RepeatJoin THEN sent+1 ELSE sent
        /\ UNCHANGED <<saved, current, match, permitted, mode, shown>>
Reply == /\ (phase = "reading" \/ (EarlyReply /\ phase = "closed"))
         /\ phase' = "done"
         /\ shown' = IF saved /\ (match \/ SkipMatch) THEN "saved" ELSE "fresh"
         /\ UNCHANGED <<saved, current, match, permitted, sent, mode>>
Rest == /\ phase \in {"done","closed"} /\ UNCHANGED vars
Next == Leave \/ Change \/ Ask \/ Accept \/ Cancel \/ Open \/ Reply \/ Rest
Spec == Init /\ [][Next]_vars
Admitted == shown # "nothing" => permitted /\ current
Single == sent <= 1 /\ (phase = "reading" => sent = 1)
Matching == shown = "saved" => saved /\ match
===========================================================================
