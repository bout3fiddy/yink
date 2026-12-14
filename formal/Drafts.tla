------------------------------ MODULE Drafts ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* One live room. Ids are minted in order. Payloads and approval hashes are
\* opaque. Cancellation and dismissal have the same retention semantics.
CONSTANTS Limit, Count, EvictFirst, ForgetRollback, ClipText
ASSUME /\ Limit >= 2 /\ Count >= 2 * Limit + 1
VARIABLES history, nextId, reviewing, fits, pending, queued, dismissed
vars == <<history, nextId, reviewing, fits, pending, queued, dismissed>>
Ids == 1..Count
Issued == 1..(nextId - 1)
Kept == {history[i].id : i \in DOMAIN history}
With(s) == {history[i].id : i \in {k \in DOMAIN history : history[k].state = s}}
Position(id) == CHOOSE i \in DOMAIN history : history[i].id = id
SetState(id, s) == [history EXCEPT ![Position(id)].state = s]
\* Only history and reviewing are implementation state. The sets are
\* independent accounting of the promises made to guests and the owner.
Init == /\ history = <<>> /\ nextId = 1 /\ reviewing = 0 /\ fits = TRUE
        /\ pending = {} /\ queued = {} /\ dismissed = {}

Trim(h) ==
  IF Len(h) <= 2 * Limit THEN h
  ELSE LET settled == {i \in DOMAIN h : h[i].state # "pending"}
           first == CHOOSE i \in settled : \A j \in settled : i <= j
       IN IF EvictFirst THEN Tail(h)
          ELSE SubSeq(h, 1, first - 1) \o SubSeq(h, first + 1, Len(h))

Create == /\ nextId \in Ids /\ Cardinality(With("pending")) < Limit
          /\ history' = Trim(Append(history, [id |-> nextId, state |-> "pending"]))
          /\ nextId' = nextId + 1 /\ pending' = pending \cup {nextId}
          /\ UNCHANGED <<reviewing, fits, queued, dismissed>>
Dismiss(id) == /\ history' = SetState(id, "dismissed")
               /\ dismissed' = dismissed \cup {id} /\ pending' = pending \ {id}
               /\ UNCHANGED <<nextId, reviewing, fits, queued>>
\* Only the composed request reveals the final encoded size. A later
\* approval can supply different edited words to fit the same draft.
Accept(id) == /\ fits' \in BOOLEAN
              /\ history' = SetState(id, "accepted") /\ reviewing' = id
              /\ UNCHANGED <<nextId, pending, queued, dismissed>>
\* Decision and enqueue happen synchronously. A refused enqueue returns
\* the draft to the same position. No other request runs between these steps.
Enqueue == /\ reviewing # 0 /\ (fits \/ ClipText) /\ reviewing' = 0 /\ fits' = TRUE
           /\ queued' = queued \cup {reviewing} /\ pending' = pending \ {reviewing}
           /\ UNCHANGED <<history, nextId, dismissed>>
Refuse == /\ reviewing # 0 /\ reviewing' = 0 /\ fits' = TRUE
          /\ history' = IF ForgetRollback THEN history ELSE SetState(reviewing, "pending")
          /\ UNCHANGED <<nextId, pending, queued, dismissed>>
Next == \/ /\ reviewing = 0
           /\ (Create \/ \E id \in With("pending") : Dismiss(id) \/ Accept(id))
        \/ Enqueue \/ Refuse
        \/ /\ nextId > Count /\ With("pending") = {} /\ reviewing = 0 /\ UNCHANGED vars
Spec == Init /\ [][Next]_vars /\ WF_vars(Enqueue \/ Refuse)

Live == IF reviewing = 0 THEN {} ELSE {reviewing}
Retained == pending = With("pending") \cup Live
Exact == /\ With("accepted") = (queued \cap Kept) \cup Live
         /\ With("dismissed") = dismissed \cap Kept
         /\ Issued = pending \cup queued \cup dismissed
         /\ pending \cap queued = {} /\ pending \cap dismissed = {} /\ queued \cap dismissed = {}
Bounds == /\ Len(history) <= 2 * Limit /\ Cardinality(pending) <= Limit
          /\ Cardinality(Kept) = Len(history) /\ Kept \subseteq Issued
          /\ \A i, j \in DOMAIN history : i < j => history[i].id < history[j].id
\* A refusal includes validation failure or a failed write before rename.
\* A lost reply after commit is an enqueue, never a new pending draft.
CompleteText == [][~fits => queued' = queued]_vars
Returns == (reviewing # 0) ~> (reviewing = 0)
=============================================================================
