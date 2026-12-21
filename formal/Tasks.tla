----------------------------- MODULE Tasks -----------------------------
EXTENDS Naturals
\* Two loose boards, same topic. Model one suggestion per board across
\* skip cooldown, mute, acceptance, completion, reopening and retirement.
CONSTANTS CrossBoard, DropKept, BypassMute, AcceptLate, RewriteOpen, RecountOpen
VARIABLES a, b, muted, skipped, live, rewritten, adds, open_adds
vars == <<a,b,muted,skipped,live,rewritten,adds,open_adds>>
Init == /\ a = "none" /\ b = "none" /\ muted = FALSE /\ skipped = FALSE
        /\ live = TRUE /\ rewritten = FALSE /\ adds = 0 /\ open_adds = 0
SuggestA == /\ live /\ a = "none" /\ ~skipped /\ (~muted \/ BypassMute)
            /\ a' = "suggested"
            /\ b' = IF CrossBoard THEN "none" ELSE b
            /\ UNCHANGED <<muted, skipped, live, rewritten, adds, open_adds>>
SuggestOpen == /\ live /\ a = "open" /\ ~skipped /\ ~muted
               /\ rewritten' = (rewritten \/ RewriteOpen)
               /\ UNCHANGED <<a, b, muted, skipped, live, adds, open_adds>>
SuggestB == /\ b = "none" /\ b' = "suggested"
            /\ UNCHANGED <<a, muted, skipped, live, rewritten, adds, open_adds>>
Skip == /\ a = "suggested" /\ a' = "none" /\ skipped' = TRUE
        /\ UNCHANGED <<b, muted, live, rewritten, adds, open_adds>>
Keep == /\ a = "suggested" /\ a' = "open"
        /\ UNCHANGED <<b, muted, skipped, live, rewritten, adds, open_adds>>
Done == /\ a = "open" /\ a' = "done"
        /\ UNCHANGED <<b, muted, skipped, live, rewritten, adds, open_adds>>
Reopen == /\ a = "done" /\ a' = "open"
          /\ UNCHANGED <<b, muted, skipped, live, rewritten, adds, open_adds>>
AddA == /\ live /\ (IF RecountOpen THEN open_adds < 2 ELSE adds < 2) /\ adds < 3
        /\ adds' = adds + 1 /\ open_adds' = open_adds + 1
        /\ UNCHANGED <<a, b, muted, skipped, live, rewritten>>
CompleteAdd == /\ open_adds > 0 /\ open_adds' = open_adds - 1
               /\ UNCHANGED <<a, b, muted, skipped, live, rewritten, adds>>
Mute == /\ (live \/ AcceptLate) /\ muted' = ~muted
        /\ UNCHANGED <<a, b, skipped, live, rewritten, adds, open_adds>>
DeleteBoard == /\ live /\ live' = FALSE /\ a' = IF DropKept \/ a = "suggested" THEN "none" ELSE a
               /\ muted' = FALSE /\ adds' = 0 /\ UNCHANGED <<b, skipped, rewritten, open_adds>>
Expire == /\ skipped' = FALSE
          /\ a' = IF a = "suggested" THEN "none" ELSE a
          /\ b' = IF b = "suggested" THEN "none" ELSE b
          /\ UNCHANGED <<muted, live, rewritten, adds, open_adds>>
Late == /\ ~live /\ UNCHANGED vars
Next == Late \/ SuggestA \/ SuggestOpen \/ SuggestB \/ Skip \/ Keep \/ Done \/ Reopen
        \/ AddA \/ CompleteAdd \/ Mute \/ DeleteBoard \/ Expire
Spec == Init /\ [][Next]_vars
Retired == ~live => ~muted /\ a # "suggested"
Cooldown == skipped => a = "none"
Intact == ~rewritten
AddsBounded == adds <= 2
Independent == [][SuggestA => b' = b]_vars
Preserved == [][(a \in {"open","done"}) => a' \in {"open","done"}]_vars
Silence == [][muted /\ a = "none" => a' # "suggested"]_vars
=============================================================================
