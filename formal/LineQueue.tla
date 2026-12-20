--------------------------- MODULE LineQueue ---------------------------
EXTENDS Naturals, FiniteSets, Sequences
\* Bounded stream slots with a FIFO waiter queue and async wake handoff
\* (src/client/direct_line.ts). Freed slots stay reserved across the
\* promise gap so later arrivals cannot jump earlier waiters, unrelated
\* frames cannot wake extra waiters, and cancelled woken waiters pass
\* their vacancy on.
CONSTANTS DropHandoff, AllowJump, BoolReserve
VARIABLES next_req, open, waiting, woken, aborted, started, over, reserved
vars == <<next_req, open, waiting, woken, aborted, started, over, reserved>>

Cap == 2
Reqs == 1..4
SeqElems(s) == {s[i] : i \in 1..Len(s)}
Full == IF BoolReserve THEN (Cardinality(open) >= Cap \/ reserved > 0)
        ELSE (Cardinality(open) + reserved >= Cap)
HasRoom(o, r) == IF BoolReserve THEN Cardinality(o) < Cap ELSE Cardinality(o) + r < Cap

Init ==
    /\ next_req = 1
    /\ open = {}
    /\ waiting = <<>>
    /\ woken = <<>>
    /\ aborted = {}
    /\ started = <<>>
    /\ over = FALSE
    /\ reserved = 0

\* Reserve and wake queued waiters while slots are available.
Wake(o, w, k, r) ==
    IF over \/ Len(w) = 0 \/ ~HasRoom(o, r) THEN
        [waiting |-> w, woken |-> k, reserved |-> IF BoolReserve THEN 0 ELSE r]
    ELSE
        LET head == Head(w)
            tail == Tail(w)
            r1 == IF BoolReserve THEN 1 ELSE r + 1
            k1 == Append(k, head)
        IN IF ~BoolReserve /\ Len(tail) > 0 /\ Cardinality(o) + r1 < Cap THEN
            [waiting |-> Tail(tail), woken |-> Append(k1, Head(tail)), reserved |-> r1 + 1]
           ELSE
            [waiting |-> tail, woken |-> k1, reserved |-> r1]

Enter ==
    /\ ~over
    /\ next_req <= 4
    /\ LET r == next_req
           take_now ==
               IF AllowJump THEN Cardinality(open) < Cap
               ELSE ~Full /\ Len(waiting) = 0 /\ reserved = 0
       IN /\ next_req' = next_req + 1
          /\ IF take_now THEN
                /\ open' = open \cup {r}
                /\ started' = Append(started, r)
                /\ UNCHANGED <<waiting, woken, reserved>>
             ELSE
                LET res == Wake(open, Append(waiting, r), woken, reserved)
                IN /\ waiting' = res.waiting
                   /\ woken' = res.woken
                   /\ reserved' = res.reserved
                   /\ UNCHANGED <<open, started>>
    /\ UNCHANGED <<aborted, over>>

Finish(r) ==
    /\ ~over
    /\ r \in open
    /\ LET o == open \ {r}
           res == Wake(o, waiting, woken, reserved)
       IN /\ open' = o
          /\ waiting' = res.waiting
          /\ woken' = res.woken
          /\ reserved' = res.reserved
    /\ UNCHANGED <<next_req, aborted, started, over>>

\* Another stream's frame calls wake_next while a vacancy is already reserved.
OtherFrame ==
    /\ ~over
    /\ Len(woken) > 0
    /\ LET res == Wake(open, waiting, woken, reserved)
       IN /\ waiting' = res.waiting
          /\ woken' = res.woken
          /\ reserved' = res.reserved
    /\ UNCHANGED <<next_req, open, aborted, started, over>>

AbortWaiting(r) ==
    /\ ~over
    /\ r \in SeqElems(waiting)
    /\ waiting' = SelectSeq(waiting, LAMBDA x : x # r)
    /\ aborted' = aborted \cup {r}
    /\ UNCHANGED <<next_req, open, woken, started, over, reserved>>

AbortWoken(r) ==
    /\ ~over
    /\ r \in SeqElems(woken)
    /\ r \notin aborted
    /\ aborted' = aborted \cup {r}
    /\ UNCHANGED <<next_req, open, waiting, woken, started, over, reserved>>

Resume ==
    /\ Len(woken) > 0
    /\ LET r == Head(woken)
           k0 == Tail(woken)
           r0 == IF reserved > 0 THEN reserved - 1 ELSE 0
       IN IF over \/ r \in aborted THEN
              IF DropHandoff \/ over THEN
                  /\ woken' = k0
                  /\ reserved' = r0
                  /\ UNCHANGED <<open, waiting, started>>
              ELSE
                  LET res == Wake(open, waiting, k0, r0)
                  IN /\ waiting' = res.waiting
                     /\ woken' = res.woken
                     /\ reserved' = res.reserved
                     /\ UNCHANGED <<open, started>>
          ELSE IF Cardinality(open) < Cap THEN
              /\ open' = open \cup {r}
              /\ woken' = k0
              /\ reserved' = r0
              /\ started' = Append(started, r)
              /\ UNCHANGED waiting
          ELSE
              /\ waiting' = Append(waiting, r)
              /\ woken' = k0
              /\ reserved' = r0
              /\ UNCHANGED <<open, started>>
    /\ UNCHANGED <<next_req, aborted, over>>

Close ==
    /\ ~over
    /\ over' = TRUE
    /\ waiting' = <<>>
    /\ UNCHANGED <<next_req, open, woken, aborted, started, reserved>>

Idle == UNCHANGED vars

Next ==
    \/ Enter
    \/ OtherFrame
    \/ Resume
    \/ Close
    \/ Idle
    \/ \E r \in Reqs : Finish(r) \/ AbortWaiting(r) \/ AbortWoken(r)

Spec == Init /\ [][Next]_vars

\* Open streams plus reserved vacancies never exceed capacity, and each woken
\* waiter owns exactly one reserved slot.
Bounded ==
    /\ Cardinality(open) <= Cap
    /\ Cardinality(open) + reserved <= Cap
    /\ reserved = Len(woken)

\* Requests enter open streams strictly in arrival order (no queue jumping).
Fifo ==
    \A i, j \in 1..Len(started) : i < j => started[i] < started[j]

\* Whenever the line is live and waiters remain, no free slot sits unreserved.
NoIdleVacancy ==
    ~over => (Cardinality(open) + reserved = Cap \/ Len(waiting) = 0)
========================================================================
