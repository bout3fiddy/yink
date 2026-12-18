----------------------------- MODULE Requests -----------------------------
EXTENDS Naturals
\* One slot in a full journal. Before rotation it holds a person's ended request.
\* After rotation it holds the next receipt. "fresh" and "exposed" both encode
\* as queued, but only "fresh" has the unpolled mark on disk.
\* A question stays attached after the user chooses, until the request ends.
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

\* compare.ts starts just after queue. The full check starts one write earlier.
Init == /\ disk = IF Full THEN Previous ELSE Fresh
        /\ view = disk /\ kept = ~Full /\ change = "none"
        /\ answers = 0 /\ checked = FALSE

\* The slot and the ask it gives up commit together. Failure before commit
\* stutters. Restart can follow any commit, even before its reply arrives.
Write(r) ==
    /\ kept' = (kept \/ disk = Previous)
    /\ disk' = IF ExposeEarly /\ r.phase = "exposed" THEN disk ELSE r
    /\ view' = r
    /\ answers' = IF Answered(r) THEN answers + 1 ELSE answers
    /\ UNCHANGED <<change, checked>>

\* KeepSplit commits the ask first. A crash can now find it in both places.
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
\* An upgrade may find a retired kind at any of the open phases.
Retire == /\ Serving /\ ~Ended(view) /\ Write(Finish(view, "retired"))

\* The registry commits first. During recovery no request operations are served.
Handoff == /\ Serving /\ Held(view) /\ change' = "handoff"
           /\ UNCHANGED <<disk, view, answers, checked, kept>>
Remove == /\ Serving /\ Held(view) /\ change' = "remove"
          /\ UNCHANGED <<disk, view, answers, checked, kept>>
Recover == /\ change # "none" /\ Held(view)
           /\ view' = Interrupt(view)
           /\ disk' = IF change = "remove" THEN view' ELSE disk
           /\ UNCHANGED <<change, answers, checked, kept>>
Restart == /\ view' = disk /\ UNCHANGED <<disk, change, answers, checked, kept>>
\* A later write, including a check mark, folds a handoff into the journal.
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
\* Continuous crashes can undo the in-memory handoff. Each recovery must finish
\* if continuously enabled. No promise that a subsequent journal write occurs.
Reopens == (change # "none" /\ Held(view)) ~> (view.phase = "interrupted")
=============================================================================
