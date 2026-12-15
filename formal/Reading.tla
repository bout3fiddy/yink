------------------------------ MODULE Reading ------------------------------
\* The browser clamps the thread when the footer leaves. An equal-height
\* replacement may produce a scroll event without any resize notification.
CONSTANTS MissSwap, ForceFollow
VARIABLES reading, following, bottom, pending, fresh
vars == <<reading, following, bottom, pending, fresh>>
Init == /\ reading = FALSE /\ following = TRUE /\ bottom = TRUE
        /\ pending = "none" /\ fresh = FALSE
Reader == /\ pending = "none" /\ reading' = ~reading /\ following' = reading
          /\ bottom' = reading /\ fresh' = FALSE /\ UNCHANGED pending
Layout == /\ pending = "none" /\ pending' \in {"swap", "resize"}
          /\ bottom' = FALSE /\ UNCHANGED <<reading, following, fresh>>
Settle == /\ pending # "none" /\ pending' = "none"
          /\ bottom' = (ForceFollow \/ (following /\ ~(MissSwap /\ pending = "swap")))
          /\ following' = bottom' /\ fresh' = (fresh /\ ~following')
          /\ UNCHANGED reading
Answer == /\ pending = "none" /\ fresh' = ~following
          /\ UNCHANGED <<reading, following, pending, bottom>>
Next == Reader \/ Layout \/ Settle \/ Answer
Spec == Init /\ [][Next]_vars /\ WF_vars(Settle)
Visible == pending = "none" /\ ~reading => bottom /\ following /\ ~fresh
Preserved == reading => ~following /\ ~bottom
Settled == (pending # "none") ~> (pending = "none")
============================================================================
