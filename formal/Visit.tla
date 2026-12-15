----------------------------- MODULE Visit -----------------------------
EXTENDS Naturals
\* One subscription. React cleanup and the address change can come in either
\* order. Work may even leave synchronously while it installs a disposer.
CONSTANTS WaitForPaint, DoubleClose, StartLate
VARIABLES phase, rendering, cleanups, calls
vars == <<phase, rendering, cleanups, calls>>
Init == /\ phase = "new" /\ rendering = FALSE /\ calls = 0 /\ cleanups = 0
Start == /\ phase = "new" /\ (~rendering \/ StartLate)
         /\ phase' = "opening" /\ calls' = 1 /\ UNCHANGED <<rendering, cleanups>>
Ready == /\ phase = "opening"
         /\ phase' = IF rendering THEN "closed" ELSE "active"
         /\ cleanups' = (IF rendering THEN 1 ELSE 0) /\ UNCHANGED <<rendering, calls>>
Turn == /\ ~rendering /\ rendering' = TRUE
        /\ LET retire == phase = "active" /\ ~WaitForPaint
           IN /\ phase' = IF retire THEN "closed" ELSE phase
              /\ cleanups' = IF retire THEN 1 ELSE cleanups
        /\ UNCHANGED calls
Unmount == /\ phase = "active" \/ (phase = "closed" /\ cleanups = 1 /\ DoubleClose)
           /\ phase' = "closed" /\ cleanups' = cleanups + 1
           /\ UNCHANGED <<rendering, calls>>
End == rendering /\ phase \in {"closed","new"} /\ UNCHANGED vars
Next == Start \/ Ready \/ Turn \/ Unmount \/ End
Spec == Init /\ [][Next]_vars /\ WF_vars(Ready)
Synchronous == rendering => phase # "active"
Once == cleanups <= calls
NoLate == [][rendering => calls' = calls]_vars
Released == (rendering /\ calls = 1) ~> (cleanups = 1)
============================================================================
