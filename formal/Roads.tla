----------------------------- MODULE Roads -----------------------------
EXTENDS Naturals
\* A board request waits for its first meeting. A background check of a blocked
\* network leaves requests refused until it returns. Only reads retry on loss.
\* The second gate at the handshake server knows whether a Mac is direct.
CONSTANTS RetryPost, BypassBlock, AcceptData, RetryFallback
VARIABLES line, direct, verb, phase, tries, path, carried
vars == <<line,direct,verb,phase,tries,path,carried>>
Init == /\ line = "idle" /\ direct \in BOOLEAN /\ verb \in {"read","write"}
        /\ phase = "waiting" /\ tries = 0 /\ path = "none" /\ carried = FALSE
Meet == /\ line \in {"idle","unmet"} /\ line' = "meeting"
        /\ UNCHANGED <<direct,verb,phase,tries,path,carried>>
Result == /\ line \in {"meeting","blocked"} /\ line' \in {"open","unmet","off","blocked"}
          /\ UNCHANGED <<direct,verb,phase,tries,path,carried>>
Route ==
    /\ phase = "waiting" /\ line \in {"open","unmet","off","blocked"}
    /\ path' = CASE line = "open" -> "line"
                 [] tries > 0 /\ ~RetryFallback -> "refused"
                 [] line = "blocked" /\ ~BypassBlock -> "refused"
                 [] OTHER -> "handshake"
    /\ carried' = (path' = "handshake" /\ (~direct \/ AcceptData))
    /\ tries' = tries+1
    /\ phase' = IF path' = "line" THEN "sending" ELSE "ended"
    /\ UNCHANGED <<line,direct,verb>>
Loss == /\ phase = "sending" /\ line' = "idle"
        /\ phase' = IF (verb = "read" \/ RetryPost) /\ tries = 1 THEN "waiting" ELSE "ended"
        /\ UNCHANGED <<direct,verb,tries,path,carried>>
Finish == /\ phase \in {"waiting","sending"} /\ phase' = "ended"
          /\ UNCHANGED <<line,direct,verb,tries,path,carried>>
Rest == /\ phase = "ended" /\ UNCHANGED vars
Next == Meet \/ Result \/ Route \/ Loss \/ Finish \/ Rest
Spec == Init /\ [][Next]_vars
NoAutoPost == tries <= (IF verb = "read" THEN 2 ELSE 1)
OnlyDirect == direct => ~carried
RetryLine == [][(Route /\ tries = 1) => path' # "handshake"]_vars
Blocked == [][(Route /\ line = "blocked") => path' = "refused"]_vars
=============================================================================
