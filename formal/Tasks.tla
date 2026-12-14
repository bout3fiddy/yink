----------------------------- MODULE Tasks -----------------------------
EXTENDS Naturals
\* Two loose boards, same topic. Model one suggestion per board across
\* skip cooldown, mute, acceptance, completion, reopening and retirement.
CONSTANTS CrossBoard, DropKept, BypassMute
VARIABLES a, b, muted, skipped
vars == <<a,b,muted,skipped>>
Init == /\ a = "none" /\ b = "none" /\ muted = FALSE /\ skipped = FALSE
SuggestA == /\ a = "none" /\ ~skipped /\ (~muted \/ BypassMute)
            /\ a' = "suggested"
            /\ b' = IF CrossBoard THEN "none" ELSE b
            /\ UNCHANGED <<muted, skipped>>
SuggestB == /\ b = "none" /\ b' = "suggested" /\ UNCHANGED <<a, muted, skipped>>
Skip == /\ a = "suggested" /\ a' = "none" /\ skipped' = TRUE
        /\ UNCHANGED <<b,muted>>
Keep == /\ a = "suggested" /\ a' = "open" /\ UNCHANGED <<b,muted,skipped>>
Done == /\ a = "open" /\ a' = "done" /\ UNCHANGED <<b,muted,skipped>>
Reopen == /\ a = "done" /\ a' = "open" /\ UNCHANGED <<b,muted,skipped>>
Mute == /\ muted' = ~muted /\ UNCHANGED <<a,b,skipped>>
DeleteBoard == /\ a' = IF DropKept \/ a = "suggested" THEN "none" ELSE a
               /\ muted' = FALSE /\ UNCHANGED <<b,skipped>>
Expire == /\ skipped' = FALSE
          /\ a' = IF a = "suggested" THEN "none" ELSE a
          /\ b' = IF b = "suggested" THEN "none" ELSE b
          /\ UNCHANGED muted
Next == SuggestA \/ SuggestB \/ Skip \/ Keep \/ Done \/ Reopen \/ Mute \/ DeleteBoard \/ Expire
Spec == Init /\ [][Next]_vars
Cooldown == skipped => a = "none"
Independent == [][SuggestA => b' = b]_vars
Preserved == [][(a \in {"open","done"}) => a' \in {"open","done"}]_vars
Silence == [][muted /\ a = "none" => a' # "suggested"]_vars
=============================================================================
