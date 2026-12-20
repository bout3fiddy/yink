----------------------------- MODULE PlaceTurn -----------------------------
EXTENDS Naturals
\* A phone's earlier Home, this iPad's choice of Settings and the phone's
\* next turn can arrive in any order. The middle write may be refused, or
\* accepted with its reply lost so its echo arrives on a later poll.
CONSTANTS DeliverEarly, LoseNewer, KeepDetail, SuppressEcho
VARIABLES phase, screen, seen, detail, chose, stopped
vars == <<phase, screen, seen, detail, chose, stopped>>
Init == /\ phase = "idle" /\ screen = 2 /\ seen = 0 /\ detail = TRUE
        /\ chose = FALSE /\ stopped = FALSE
Pending == phase \in {"queued", "posting"}
Select == /\ phase = "idle" /\ phase' = "queued" /\ chose' = TRUE
          /\ detail' = (KeepDetail /\ detail) /\ UNCHANGED <<screen, seen, stopped>>
Post == /\ phase = "queued" /\ phase' = "posting"
        /\ UNCHANGED <<screen, seen, detail, chose, stopped>>
Observe == /\ chose /\ ~stopped /\ \E id \in {1, 2, 3} :
             /\ (id = 2 => phase = "settled" /\ seen = 1)
             /\ seen' = IF id > seen THEN id ELSE seen
             /\ screen' =
                  IF id > seen /\ (DeliverEarly \/ ~Pending) /\ ~(id = 2 /\ SuppressEcho)
                  THEN id ELSE screen
           /\ UNCHANGED <<phase, detail, chose, stopped>>
Resolve == /\ phase = "posting" /\ phase' = "settled"
           /\ \E ack \in {0, 2} : seen' = IF ack > seen THEN ack ELSE seen
           /\ screen' = IF seen' = 0 \/ seen' = 2 \/ LoseNewer THEN screen ELSE seen'
           /\ UNCHANGED <<chose, detail, stopped>>
Stop == /\ Pending /\ phase' = "off" /\ stopped' = TRUE
        /\ UNCHANGED <<screen, seen, detail, chose>>
End == stopped /\ UNCHANGED vars
Next == Select \/ Post \/ Observe \/ Resolve \/ Stop \/ End
Spec == Init /\ [][Next]_vars /\ WF_vars(Post) /\ WF_vars(Resolve)
Selected == chose => ~detail
Local == Pending \/ stopped => screen = 2
Latest == phase = "settled" /\ seen > 0 => screen = seen
Ends == Pending ~> ~Pending
============================================================================
