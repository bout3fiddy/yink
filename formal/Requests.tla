----------------------------- MODULE Requests -----------------------------
EXTENDS Naturals
CONSTANTS Full, KeepSplit, ExposeEarly, KeepDraft, KeepQuestion
VARIABLES disk, view, change, answers, checked, kept
vars == <<disk, view, change, answers, checked, kept>>

Fresh == [phase |-> "fresh", draft |-> FALSE, question |-> "none"]
Previous == [Fresh EXCEPT !.phase = "previous"]
Held(r) == r.phase \in {"exposed", "received", "working"}
Active(r) == r.phase \in {"received", "working"}
Answered(r) == r.phase \in {"updated", "failed"}
Ended(r) == Answered(r) \/ r.phase \in {"stopped", "retired", "interrupted"}
Finish(r, why) == [r EXCEPT !.phase = why, !.draft = FALSE, !.question = "none"]
Interrupt(r) ==
    [r EXCEPT !.phase = "interrupted",
              !.draft = IF KeepDraft THEN @ ELSE FALSE,
              !.question = IF KeepQuestion THEN @ ELSE "none"]

Init == /\ disk = IF Full THEN Previous ELSE Fresh
        /\ view = disk /\ kept = ~Full /\ change = "none"
        /\ answers = 0 /\ checked = FALSE

Write(r) ==
    /\ kept' = (kept \/ disk = Previous)
    /\ disk' = IF ExposeEarly /\ r.phase = "exposed" THEN disk ELSE r
    /\ view' = r
    /\ answers' = IF Answered(r) THEN answers + 1 ELSE answers
    /\ UNCHANGED <<change, checked>>

Rotate == /\ disk = Previous /\ Write(IF KeepSplit /\ ~kept THEN Previous ELSE Fresh)
Serving == change = "none" /\ view # Previous
Expose == /\ Serving /\ view.phase = "fresh" /\ Write([view EXCEPT !.phase = "exposed"])
Receive == /\ Serving /\ view.phase = "exposed" /\ Write([view EXCEPT !.phase = "received"])
Work == /\ Serving /\ Active(view) /\ Write([view EXCEPT !.phase = "working"])
Draft == /\ Serving /\ Active(view)
         /\ Write([view EXCEPT !.phase = "working", !.draft = TRUE])
Ask == /\ Serving /\ Active(view) /\ Write([view EXCEPT !.question = "pending"])
Choose == /\ Serving /\ view.question = "pending" /\ Write([view EXCEPT !.question = "chosen"])
Answer == /\ Serving /\ Active(view) /\ Write(Finish(view, "updated"))
Fail == /\ Serving /\ Active(view) /\ Write(Finish(view, "failed"))
Stop == /\ Serving /\ ~Ended(view) /\ Write(Finish(view, "stopped"))
Retire == /\ Serving /\ ~Ended(view) /\ Write(Finish(view, "retired"))

Handoff == /\ Serving /\ Held(view) /\ change' = "handoff"
           /\ UNCHANGED <<disk, view, answers, checked, kept>>
Remove == /\ Serving /\ Held(view) /\ change' = "remove"
          /\ UNCHANGED <<disk, view, answers, checked, kept>>
Recover == /\ change # "none" /\ Held(view)
           /\ view' = Interrupt(view)
           /\ disk' = IF change = "remove" THEN view' ELSE disk
           /\ UNCHANGED <<change, answers, checked, kept>>
Restart == /\ view' = disk /\ UNCHANGED <<disk, change, answers, checked, kept>>
Flush == /\ view.phase = "interrupted" /\ disk # view /\ Write(view)
Check == /\ Ended(view) /\ checked' = ~checked /\ disk' = view
         /\ UNCHANGED <<view, change, answers, kept>>
Next == Rotate \/ Expose \/ Receive \/ Work \/ Draft \/ Ask \/ Choose \/ Answer \/ Fail
        \/ Stop \/ Retire \/ Handoff \/ Remove \/ Recover \/ Restart \/ Flush \/ Check
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover)

AskOnce == (disk = Previous) # kept
Exposed == view.phase = "exposed" => disk.phase = "exposed"
DraftSafe == \A r \in {view, disk} : r.draft => r.phase = "working"
QuestionSafe == \A r \in {view, disk} : r.question # "none" => Active(r)
Counts == /\ answers = (IF Answered(view) THEN 1 ELSE 0)
          /\ checked => Ended(disk)
Replay == /\ (view # disk => /\ change = "handoff" /\ Held(disk)
                             /\ view = Finish(disk, "interrupted"))
          /\ (change # "none" => Held(view) \/ view.phase = "interrupted")
Final == [][Ended(disk) => disk' = disk]_vars
Reopens == (change # "none" /\ Held(view)) ~> (view.phase = "interrupted")
=============================================================================
