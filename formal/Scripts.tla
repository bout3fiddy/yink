----------------------------- MODULE Scripts -----------------------------
EXTENDS Naturals
\* Permission follows the source hash, not the shape. A worker sends a
\* batch touching two shapes. A screen is read-only for script edits. The left
\* shape is a group the batch may move or remove, with all it holds: held is a lock inside it.
CONSTANTS TrustShape, IgnoreLock, HalfBatch, EditStage, SkipHeld
VARIABLES hash, allowed, running, queued, role, locked, left, right, held
vars == <<hash,allowed,running,queued,role,locked,left,right,held>>
Init == /\ hash = 1 /\ allowed = {} /\ running = 0 /\ queued = 0
        /\ role \in {"draw","stage"} /\ locked = FALSE /\ left = 0 /\ right = 0
        /\ held = FALSE
Allow == /\ running = 0 /\ allowed' = allowed \cup {hash} /\ running' = hash
         /\ UNCHANGED <<hash,queued,role,locked,left,right,held>>
Stop == /\ running # 0 /\ allowed' = allowed \ {hash} /\ running' = 0
        /\ queued' = 0 /\ UNCHANGED <<hash,role,locked,left,right,held>>
Replace == /\ hash' = 3-hash /\ queued' = 0
           /\ running' = IF hash' \in allowed \/ (TrustShape /\ running # 0) THEN hash' ELSE 0
           /\ UNCHANGED <<allowed,role,locked,left,right,held>>
Queue == /\ running # 0 /\ queued' = running
         /\ UNCHANGED <<hash,allowed,running,role,locked,left,right,held>>
Lock == /\ locked' = ~locked /\ UNCHANGED <<hash,allowed,running,queued,role,left,right,held>>
Hold == /\ held' = ~held /\ UNCHANGED <<hash,allowed,running,queued,role,locked,left,right>>
Apply == /\ queued # 0 /\ queued' = 0
         /\ LET permitted == (role = "draw" \/ EditStage)
                 shut == locked \/ (held /\ ~SkipHeld)
            IN /\ left' = IF permitted /\ (~shut \/ IgnoreLock \/ HalfBatch) THEN 1-left ELSE left
               /\ right' = IF permitted /\ (~shut \/ IgnoreLock) THEN 1-right ELSE right
         /\ UNCHANGED <<hash,allowed,running,role,locked,held>>
Next == Allow \/ Stop \/ Replace \/ Queue \/ Lock \/ Hold \/ Apply
Spec == Init /\ [][Next]_vars
Consent == running = 0 \/ (running = hash /\ hash \in allowed)
Atomic == left = right
Locked == [][locked => UNCHANGED <<left,right>>]_vars
Held == [][held => UNCHANGED <<left,right>>]_vars
ReadOnly == role = "stage" => left = 0 /\ right = 0
=============================================================================
