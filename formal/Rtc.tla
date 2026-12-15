------------------------------- MODULE Rtc -------------------------------
\* One fixture process. Offer includes completion of the answer. Other events
\* queue while that call runs. A failed operation or full queue means Stop.
EXTENDS Naturals
CONSTANTS EarlyData, Reopen, RepeatAnswer, EchoClose
VARIABLES phase, lanes, effect, fault
vars == <<phase, lanes, effect, fault>>
Init == /\ phase = "New" /\ lanes = <<"Waiting", "Waiting">>
        /\ effect = "None" /\ fault = "None"
Stop == /\ phase' = "Done" /\ effect' = "Stop"
        /\ UNCHANGED <<lanes, fault>>
Offer == IF phase = "New" \/ RepeatAnswer
         THEN /\ phase' = "Active" /\ effect' = "Answer"
              /\ fault' = IF phase = "New" THEN "None" ELSE "Twice"
              /\ UNCHANGED lanes
         ELSE Stop
Ice == IF phase = "Active"
       THEN /\ effect' = "Ice" /\ UNCHANGED <<phase, lanes, fault>>
       ELSE Stop
Open(i) == IF phase = "Active" /\ (lanes[i] = "Waiting" \/ Reopen)
           THEN /\ lanes' = [lanes EXCEPT ![i] = "Open"] /\ effect' = "Open"
                /\ fault' = IF lanes[i] = "Waiting" THEN "None" ELSE "Reused"
                /\ UNCHANGED phase
           ELSE Stop
Data(i) == IF (phase = "Active" /\ lanes[i] = "Open") \/ EarlyData
           THEN /\ effect' = "Forward" /\ UNCHANGED <<phase, lanes>>
                /\ fault' = IF phase = "Active" /\ lanes[i] = "Open"
                            THEN "None" ELSE "Late"
           ELSE Stop
Close(i) == IF phase = "Active" /\ lanes[i] = "Open"
            THEN /\ lanes' = [lanes EXCEPT ![i] = "Closed"] /\ effect' = "Close"
                 /\ UNCHANGED <<phase, fault>>
            ELSE Stop
Callback(i) == IF phase = "Active" /\ lanes[i] = "Closed"
               THEN /\ effect' = IF EchoClose THEN "Close" ELSE "Ignore"
                    /\ fault' = IF EchoClose THEN "Duplicate" ELSE "None"
                    /\ UNCHANGED <<phase, lanes>>
               ELSE Close(i)
Next == Offer \/ Ice \/ Stop \/
        (\E i \in 1..2: Open(i) \/ Data(i) \/ Close(i) \/ Callback(i))
Spec == Init /\ [][Next]_vars
Admitted == fault # "Late"
Unique == fault # "Reused"
SingleClose == fault # "Duplicate"
Once == fault # "Twice"
Terminal == phase = "Done" => effect = "Stop"
===========================================================================
