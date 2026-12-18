------------------------------ MODULE Pending ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* One page and one Mac board across drops, lost acknowledgements and Mac
\* restarts. Each local edit is tracked under its record id in the page's
\* pending queue until acknowledged or confirmed in a reconnect snapshot.
\* A Mac restart preserves committed records, jumps the document clock and
\* drops tombstones so the reconnecting page receives a full snapshot and
\* rebases its pending queue on top of it. Assumes durable commits before
\* acknowledgement, one pending edit per record id and idempotent re-application.
CONSTANTS MaxRestarts,
          DropOnReconnect, DropOnWipe, ForgetOnSend, ReapplyAcked, SkipClockJump
Ids == {1, 2}
VARIABLES conn, made, pending, sent, acks, ack_clock,
          mac, applied, clock, hist, last_clock, restarts, page_epoch
vars == <<conn, made, pending, sent, acks, ack_clock,
          mac, applied, clock, hist, last_clock, restarts, page_epoch>>

Range(s) == {s[k] : k \in DOMAIN s}

Init ==
  /\ conn = "online"
  /\ made = {} /\ pending = {}
  /\ sent = <<>> /\ acks = <<>> /\ ack_clock = [i \in Ids |-> 0]
  /\ mac = {} /\ applied = [i \in Ids |-> 0]
  /\ clock = 0 /\ hist = 0 /\ last_clock = 0
  /\ restarts = 0 /\ page_epoch = 0

\* A person draws or edits record i, whether online, offline or reconnecting.
Edit(i) ==
  /\ i \notin made
  /\ made' = made \cup {i}
  /\ pending' = pending \cup {i}
  /\ UNCHANGED <<conn, sent, acks, ack_clock, mac, applied,
                 clock, hist, last_clock, restarts, page_epoch>>

\* While online, the page sends a pending edit that is not already in flight.
Push(i) ==
  /\ conn = "online"
  /\ i \in pending
  /\ i \notin Range(sent)
  /\ i \notin Range(acks)
  /\ sent' = Append(sent, i)
  /\ pending' = IF ForgetOnSend THEN pending \ {i} ELSE pending
  /\ UNCHANGED <<conn, made, acks, ack_clock, mac, applied,
                 clock, hist, last_clock, restarts, page_epoch>>

\* The Mac commits the next pushed edit in order, advancing its clock, and queues an ack.
Commit ==
  /\ conn = "online"
  /\ Len(sent) > 0
  /\ LET i == Head(sent) IN
     /\ sent' = Tail(sent)
     /\ mac' = mac \cup {i}
     /\ applied' = [applied EXCEPT ![i] = IF @ < 2 THEN @ + 1 ELSE 2]
     /\ clock' = clock + 1
     /\ acks' = Append(acks, i)
     /\ ack_clock' = [ack_clock EXCEPT ![i] = clock + 1]
  /\ UNCHANGED <<conn, made, pending, hist, last_clock, restarts, page_epoch>>

\* The page receives the next commit acknowledgement in order.
Ack ==
  /\ conn = "online"
  /\ Len(acks) > 0
  /\ LET i == Head(acks) IN
     /\ acks' = Tail(acks)
     /\ pending' = pending \ {i}
     /\ last_clock' = ack_clock[i]
     /\ ack_clock' = [ack_clock EXCEPT ![i] = 0]
  /\ UNCHANGED <<conn, made, sent, mac, applied, clock, hist, restarts, page_epoch>>

\* Connection loss with no unacknowledged commit in flight (idle, push lost, or handshake lost).
Drop ==
  /\ conn \in {"online", "connecting"}
  /\ Len(acks) = 0
  /\ conn' = "offline" /\ sent' = <<>> /\ acks' = <<>>
  /\ ack_clock' = [i \in Ids |-> 0]
  /\ UNCHANGED <<made, pending, mac, applied, clock, hist, last_clock, restarts, page_epoch>>

\* Connection loss while a committed push's acknowledgement is still in flight.
LoseAck ==
  /\ conn = "online"
  /\ Len(acks) > 0
  /\ conn' = "offline" /\ sent' = <<>> /\ acks' = <<>>
  /\ ack_clock' = [i \in Ids |-> 0]
  /\ UNCHANGED <<made, pending, mac, applied, clock, hist, last_clock, restarts, page_epoch>>

\* The Mac restarts: committed records stay, active connections drop, and the
\* document clock jumps past any prior clock while tombstone history resets to it.
Restart ==
  /\ restarts < MaxRestarts
  /\ restarts' = restarts + 1
  /\ conn' = "offline" /\ sent' = <<>> /\ acks' = <<>>
  /\ ack_clock' = [i \in Ids |-> 0]
  /\ clock' = IF SkipClockJump THEN clock ELSE clock + 1
  /\ hist' = IF SkipClockJump THEN hist ELSE clock + 1
  /\ UNCHANGED <<made, pending, mac, applied, last_clock, page_epoch>>

\* The page opens a fresh socket and sends its lastServerClock.
Connect ==
  /\ conn = "offline"
  /\ conn' = "connecting"
  /\ UNCHANGED <<made, pending, sent, acks, ack_clock, mac, applied,
                 clock, hist, last_clock, restarts, page_epoch>>

\* The Mac replies with wipe_all (when last_clock < hist) or wipe_presence, and
\* the page rebases its pending queue over the server's state.
Reconnect ==
  /\ conn = "connecting"
  /\ LET wipe == last_clock < hist IN
     /\ conn' = "online"
     /\ last_clock' = clock
     /\ page_epoch' = IF wipe THEN restarts ELSE page_epoch
     /\ pending' = {i \in pending :
          /\ ~DropOnReconnect
          /\ ~(DropOnWipe /\ wipe)
          /\ (i \notin mac \/ ReapplyAcked)}
  /\ UNCHANGED <<made, sent, acks, ack_clock, mac, applied, clock, hist, restarts>>

PushAny == \E i \in Ids : Push(i)

Next ==
  \/ (\E i \in Ids : Edit(i))
  \/ PushAny \/ Commit \/ Ack \/ Drop \/ LoseAck \/ Restart \/ Connect \/ Reconnect

Spec ==
  /\ Init /\ [][Next]_vars
  /\ WF_vars(PushAny) /\ WF_vars(Commit) /\ WF_vars(Ack) /\ WF_vars(Reconnect)

NoLostInk == \A i \in Ids : i \in made => (i \in mac \/ i \in pending)
Once == \A i \in Ids : applied[i] <= 1 /\ ((i \in mac) <=> (applied[i] >= 1))
CurrentEpoch == conn = "online" => page_epoch = restarts
ClockOrder == /\ last_clock <= clock /\ hist <= clock
              /\ (conn = "online" => last_clock >= hist)
MonotoneClock == [][clock' >= clock /\ last_clock' >= last_clock]_vars
CommittedKept == [][mac \subseteq mac']_vars
SettledOnline ==
  \A i \in Ids : (conn = "online" /\ i \in pending) ~> (i \notin pending \/ conn # "online")
Reconnects == (conn = "connecting") ~> (conn # "connecting")
=============================================================================
