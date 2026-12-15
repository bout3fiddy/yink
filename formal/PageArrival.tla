---------------------------- MODULE PageArrival ----------------------------
EXTENDS Naturals
\* Two pages. A page is usable only after its records reach the store.
\* A script or edit spanning both pages demands a complete snapshot.
CONSTANTS OnWire, TrustPartial, RunEarly
VARIABLES phase, requested, wire, stored, visible, ran, resume
vars == <<phase,requested,wire,stored,visible,ran,resume>>
Pages == {1,2}
Init == /\ phase = "loading" /\ requested \in Pages /\ wire = {} /\ stored = {}
        /\ visible = 0 /\ ran = FALSE /\ resume = FALSE
Priority == IF requested \notin wire THEN {requested} ELSE Pages \ wire
Receive ==
    /\ phase = "loading" /\ \E i \in Priority: wire' = wire \cup {i}
    /\ UNCHANGED <<phase,requested,stored,visible,ran,resume>>
Apply ==
    /\ phase = "loading" /\ wire # stored /\ stored' = wire
    /\ phase' = IF stored' = Pages THEN "ready" ELSE phase
    /\ UNCHANGED <<wire,requested,visible,ran,resume>>
Switch ==
    /\ phase \in {"loading","ready"} /\ requested' = 3-requested /\ visible' = 0
    /\ UNCHANGED <<phase,wire,stored,ran,resume>>
Show ==
    /\ phase \in {"loading","ready"} /\ requested \in (IF OnWire THEN wire ELSE stored)
    /\ visible' = requested
    /\ UNCHANGED <<phase,requested,wire,stored,ran,resume>>
Script ==
    /\ (phase = "ready" \/ (RunEarly /\ visible # 0))
    /\ ran' = TRUE /\ UNCHANGED <<phase,requested,wire,stored,visible,resume>>
Disconnect ==
    /\ phase \in {"loading","ready"} /\ phase' \in {"lost","revoked"}
    /\ visible' = 0 /\ ran' = FALSE
    /\ resume' = (phase' = "lost" /\ (stored = Pages \/ TrustPartial))
    /\ UNCHANGED <<requested,wire,stored>>
Retry ==
    /\ phase = "lost" /\ phase' = IF resume THEN "ready" ELSE "loading"
    /\ stored' = (IF resume THEN stored ELSE {}) /\ wire' = stored'
    /\ UNCHANGED <<requested,visible,ran,resume>>
Rest == /\ phase = "revoked" /\ UNCHANGED vars
Next == Receive \/ Apply \/ Switch \/ Show \/ Script \/ Disconnect \/ Retry \/ Rest
Spec == Init /\ [][Next]_vars /\ WF_vars(Receive) /\ WF_vars(Apply)
Displayed == visible = 0 \/ (visible = requested /\ visible \in stored)
Whole == (resume \/ phase = "ready") => stored = Pages
SafeScript == ran => stored = Pages /\ phase = "ready"
Hidden == phase = "revoked" => visible = 0 /\ ~ran /\ ~resume
Loaded == (phase = "loading") ~> (phase # "loading")
=============================================================================
