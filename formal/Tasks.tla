----------------------------- MODULE Tasks -----------------------------
EXTENDS Naturals
\* Two loose boards, same topic. Model one suggestion per board across
\* skip cooldown, mute, acceptance, completion, reopening and retirement.
CONSTANTS CrossBoard, DropKept, BypassMute, AcceptLate, RewriteOpen
VARIABLES a, b, muted, skipped, live, rewritten
vars == <<a,b,muted,skipped,live,rewritten>>
Init == /\ a = "none" /\ b = "none" /\ muted = FALSE /\ skipped = FALSE
        /\ live = TRUE /\ rewritten = FALSE
SuggestA == /\ live /\ a = "none" /\ ~skipped /\ (~muted \/ BypassMute)
            /\ a' = "suggested"
            /\ b' = IF CrossBoard THEN "none" ELSE b
            /\ UNCHANGED <<muted, skipped, live, rewritten>>
SuggestOpen == /\ live /\ a = "open" /\ ~skipped /\ ~muted
               /\ rewritten' = (rewritten \/ RewriteOpen)
               /\ UNCHANGED <<a, b, muted, skipped, live>>
SuggestB == /\ b = "none" /\ b' = "suggested" /\ UNCHANGED <<a, muted, skipped, live, rewritten>>
Skip == /\ a = "suggested" /\ a' = "none" /\ skipped' = TRUE
        /\ UNCHANGED <<b, muted, live, rewritten>>
Keep == /\ a = "suggested" /\ a' = "open" /\ UNCHANGED <<b, muted, skipped, live, rewritten>>
Done == /\ a = "open" /\ a' = "done" /\ UNCHANGED <<b, muted, skipped, live, rewritten>>
Reopen == /\ a = "done" /\ a' = "open" /\ UNCHANGED <<b, muted, skipped, live, rewritten>>
Mute == /\ (live \/ AcceptLate) /\ muted' = ~muted /\ UNCHANGED <<a, b, skipped, live, rewritten>>
DeleteBoard == /\ live /\ live' = FALSE /\ a' = IF DropKept \/ a = "suggested" THEN "none" ELSE a
               /\ muted' = FALSE /\ UNCHANGED <<b, skipped, rewritten>>
Expire == /\ skipped' = FALSE
          /\ a' = IF a = "suggested" THEN "none" ELSE a
          /\ b' = IF b = "suggested" THEN "none" ELSE b
          /\ UNCHANGED <<muted, live, rewritten>>
Late == /\ ~live /\ UNCHANGED vars
Next == Late \/ SuggestA \/ SuggestOpen \/ SuggestB \/ Skip \/ Keep \/ Done \/ Reopen \/ Mute \/ DeleteBoard \/ Expire
Spec == Init /\ [][Next]_vars
Retired == ~live => ~muted /\ a # "suggested"
Cooldown == skipped => a = "none"
Intact == ~rewritten
Independent == [][SuggestA => b' = b]_vars
Preserved == [][(a \in {"open","done"}) => a' \in {"open","done"}]_vars
Silence == [][muted /\ a = "none" => a' # "suggested"]_vars
=============================================================================
