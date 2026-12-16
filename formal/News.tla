-------------------------------- MODULE News --------------------------------
EXTENDS Naturals, FiniteSets
\* A page's list waits on the board for a version other than the one on screen.
\* A bell answers it at once. Some changes ring none, so each held question is
\* also read again on a timer. A change made here puts the page ahead of its
\* list, perhaps wrongly, and what was asked before it may still call back.
CONSTANTS NoRecheck, KeepSince, AcceptLate, Linger
Last == 3
None == 8
Guess == 9
VARIABLES truth, view, clean, kept, open, ask, rung, late, missed
vars == <<truth, view, clean, kept, open, ask, rung, late, missed>>
Idle == [phase |-> "idle", since |-> None, value |-> None]
Init == /\ truth = 0 /\ view = None /\ clean = FALSE /\ kept = 0 /\ open = TRUE
        /\ ask = Idle /\ rung = FALSE /\ late = {} /\ missed = 0
\* Only a list that came from the board, with nothing changed since, is named.
Ask == /\ open /\ ask.phase = "idle"
       /\ ask' = [phase |-> "held", value |-> None,
                  since |-> IF clean \/ (KeepSince /\ view # None) THEN
                              (IF view = Guess THEN truth ELSE view) ELSE None]
       /\ rung' = FALSE /\ UNCHANGED <<truth, view, clean, kept, open, late, missed>>
Told(value) == ask' = [ask EXCEPT !.phase = "told", !.value = value]
Change == /\ truth < Last /\ truth' = truth + 1 /\ rung' \in {rung, TRUE}
          /\ UNCHANGED <<view, clean, kept, open, ask, late, missed>>
Bell == /\ ask.phase = "held" /\ ask.since # truth /\ (rung \/ ask.since = None)
        /\ Told(truth) /\ rung' = FALSE
        /\ UNCHANGED <<truth, view, clean, kept, open, late, missed>>
Recheck == /\ ask.phase = "held" /\ ask.since # truth /\ missed = 0
           /\ IF NoRecheck THEN missed' = 1 /\ ask' = ask ELSE missed' = 0 /\ Told(truth)
           /\ UNCHANGED <<truth, view, clean, kept, open, rung, late>>
Expire == /\ ask.phase = "held" /\ ask.since = truth /\ Told(truth)
          /\ UNCHANGED <<truth, view, clean, kept, open, rung, late, missed>>
Show == /\ ask.phase = "told" /\ open /\ view' = ask.value /\ clean' = TRUE /\ ask' = Idle
        /\ UNCHANGED <<truth, kept, open, rung, late, missed>>
Retire == late' = IF ask.phase = "told" THEN late \cup {ask.value} ELSE late
\* Confirmed here: the page has it already. Guessed: shown, and the board refused it.
Save == /\ open /\ truth < Last /\ truth' = truth + 1 /\ view' = truth' /\ kept' = truth'
        /\ clean' = FALSE /\ Retire /\ ask' = Idle /\ UNCHANGED <<open, rung, missed>>
Refused == /\ open /\ view # None /\ view # Guess /\ view' = Guess /\ clean' = FALSE
           /\ Retire /\ ask' = Idle /\ UNCHANGED <<truth, kept, open, rung, missed>>
Callback == \E value \in late :
              /\ late' = late \ {value} /\ view' = IF AcceptLate THEN value ELSE view
              /\ UNCHANGED <<truth, clean, kept, open, ask, rung, missed>>
Leave == /\ open /\ open' = FALSE /\ Retire /\ ask' = IF Linger THEN ask ELSE Idle
         /\ UNCHANGED <<truth, view, clean, kept, rung, missed>>
End == ~open /\ UNCHANGED vars
Next == Ask \/ Change \/ Bell \/ Recheck \/ Expire \/ Show \/ Save \/ Refused
        \/ Callback \/ Leave \/ End
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(Ask) /\ WF_vars(Bell) /\ WF_vars(Recheck)
        /\ WF_vars(Expire) /\ WF_vars(Show)
\* Nothing on screen is older than what this page was told was saved.
NoUndo == view \in {None, Guess} \/ view >= kept
\* The timer alone is enough: no change waits past one recheck.
Fresh == missed = 0
\* A question waits only on what is on screen, so a wrong guess is always replaced.
Honest == (ask.phase = "held" /\ ask.since # None) => ask.since = view
Left == ~open => ask.phase = "idle"
Settles == (truth = Last) ~> (view = truth \/ ~open)
=============================================================================
