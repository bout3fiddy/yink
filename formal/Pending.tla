------------------------------ MODULE Pending ------------------------------
EXTENDS Naturals, Sequences, FiniteSets
\* One or two pages on one Mac board across drops, lost acknowledgements and Mac
\* restarts. The pages share a link. Each edit stays in its page's
\* pending queue until acknowledged or confirmed by its own receipt.
\* A Mac restart preserves committed records, jumps the document clock and
\* drops tombstones so the reconnecting page receives a full snapshot and
\* rebases its pending queue on top of it. Assumes durable commits before
\* acknowledgement, one edit per id and both pages within receipt retention.
CONSTANTS MaxRestarts,
          DropOnReconnect, DropOnWipe, ForgetOnSend, ReapplyAcked, SkipClockJump,
          MarkOnSend, ForgetOnRestart, ShareClock, SquashOffline,
          CountPartial, CountRebase, CoverDiscard, ForgetCut, SkipAhead, Rewind,
          TrustPushId, KeepBoth, RefuseOwner, ShareGrant, UseExpired,
          AssumeHeard, Overflow, FilterOffline, FilterUndo,
          ResumeWithoutClock, RefuseLegacy
Ids == {1, 2}
Pages == {1, 2}
Unsent == [i \in Ids |-> 0]
Empty == [p \in Pages |-> 0]
VARIABLES page, pushed, committed, conn, made, pending, sent, acks, ack_clock,
          mac, applied, clock, hist, last_clock, restarts, page_epoch, trial
base == <<page, pushed, committed, conn, made, pending, sent, acks, ack_clock,
          mac, applied, clock, hist, last_clock, restarts, page_epoch>>

Range(s) == {s[k] : k \in DOMAIN s}

BaseInit ==
  /\ page \in [Ids -> Pages] /\ page[1] = 1
  /\ pushed = Unsent /\ committed = Empty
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
  /\ UNCHANGED <<page, pushed, committed>>
  /\ UNCHANGED <<conn, sent, acks, ack_clock, mac, applied,
                 clock, hist, last_clock, restarts, page_epoch>>

\* While online, the page sends a pending edit that is not already in flight.
Push(i) ==
  /\ conn = "online"
  /\ i \in pending
  /\ i \notin Range(sent)
  /\ i \notin Range(acks)
  \* Dense page clocks start at one. Omit gaps from presence and retries:
  \* only order relative to the committed prefix survives a reconnect.
  /\ LET n == 1 + Cardinality({j \in mac \cup Range(sent) : page[j] = page[i]}) IN
     /\ pushed' = [pushed EXCEPT ![i] = n]
     /\ committed' = IF MarkOnSend THEN [committed EXCEPT ![page[i]] = n] ELSE committed
  /\ sent' = Append(sent, i)
  /\ pending' = IF ForgetOnSend THEN pending \ {i} ELSE pending
  /\ UNCHANGED page
  /\ UNCHANGED <<conn, made, acks, ack_clock, mac, applied,
                 clock, hist, last_clock, restarts, page_epoch>>

\* The Mac commits the next pushed edit in order, advancing its clock, and queues an ack.
Commit ==
  /\ conn = "online"
  /\ Len(sent) > 0
  /\ LET i == Head(sent) IN
     /\ sent' = Tail(sent)
     /\ mac' = mac \cup {i}
     /\ committed' = [p \in Pages |-> IF ShareClock \/ p = page[i]
                                       THEN pushed[i] ELSE committed[p]]
     /\ applied' = [applied EXCEPT ![i] = IF @ < 2 THEN @ + 1 ELSE 2]
     /\ clock' = clock + 1
     /\ acks' = Append(acks, i)
     /\ ack_clock' = [ack_clock EXCEPT ![i] = clock + 1]
  /\ UNCHANGED <<page, pushed>>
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
  /\ UNCHANGED <<page, pushed, committed>>
  /\ UNCHANGED <<conn, made, sent, mac, applied, clock, hist, restarts, page_epoch>>

\* Connection loss with no unacknowledged commit in flight (idle, push lost, or handshake lost).
Drop ==
  /\ conn \in {"online", "connecting"}
  /\ Len(acks) = 0
  /\ conn' = "offline" /\ sent' = <<>> /\ acks' = <<>>
  /\ ack_clock' = [i \in Ids |-> 0]
  /\ UNCHANGED <<page, pushed, committed>>
  /\ UNCHANGED <<made, pending, mac, applied, clock, hist, last_clock, restarts, page_epoch>>

\* Connection loss while a committed push's acknowledgement is still in flight.
LoseAck ==
  /\ conn = "online"
  /\ Len(acks) > 0
  /\ conn' = "offline" /\ sent' = <<>> /\ acks' = <<>>
  /\ ack_clock' = [i \in Ids |-> 0]
  /\ UNCHANGED <<page, pushed, committed>>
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
  /\ committed' = IF ForgetOnRestart THEN Empty ELSE committed
  /\ UNCHANGED <<page, pushed>>
  /\ UNCHANGED <<made, pending, mac, applied, last_clock, page_epoch>>

\* The page opens a fresh socket and sends its lastServerClock.
Connect ==
  /\ conn = "offline"
  /\ conn' = "connecting"
  /\ UNCHANGED <<page, pushed, committed>>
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
          /\ (pushed[i] > committed[page[i]] \/ ReapplyAcked
              \/ (pushed[i] = 0 /\ (~SquashOffline \/ committed[page[i]] = 0)))}
  /\ pushed' = Unsent
  /\ UNCHANGED <<page, committed>>
  /\ UNCHANGED <<made, sent, acks, ack_clock, mac, applied, clock, hist, restarts>>

PushAny == \E i \in Ids : Push(i)

BaseNext ==
  \/ (\E i \in Ids : Edit(i))
  \/ PushAny \/ Commit \/ Ack \/ Drop \/ LoseAck \/ Restart \/ Connect \/ Reconnect

-----------------------------------------------------------------------------
\* Check the receipt protocol separately so that the queue/restart search above
\* retains its entire state space. Two pushes, with independent effects x,y
\* (two records or two leaves of one patch) then z. Each effect is sent once.
\* A missing effect remains eligible for ordinary replay. A net offline undo
\* cancels a missing effect, but must be sent for an effect the room took.
\* An independent writer can change every settled effect before hydration.
vars == <<base, trial>>
First == {"x", "y"}
Second == {"z"}
Offered == <<First, Second>>
Outcomes == {"full", "partial", "rebase", "discard", "stamped"}
Taken(kind) == CASE kind \in {"full", "stamped"} -> First
                 [] kind = "partial" -> {"x"}
                 [] kind = "rebase" -> {"y"}
                 [] OTHER -> {}
Owner == <<"device", 1>>
Guest == <<"guest", 1>>
Idle == [stage |-> "idle", writes |-> <<>>, proof |-> <<>>, clocks |-> <<>>,
         stream |-> Owner, claimant |-> Owner, holders |-> {1}, kind |-> "full",
         heard |-> 0, full |-> FALSE,
         later |-> {}, actual |-> {}, retained |-> FALSE, net |-> {}, redo |-> {}, undo |-> {}]
Init == BaseInit /\ trial = Idle

\* A second socket claims the same live id. Only its grant may replace
\* the old socket. The committed prefix belongs to the stream, not the socket.
Bind ==
  /\ trial = Idle /\ BaseInit /\ page[2] = 1
  /\ trial' = [Idle EXCEPT !.stage = "live"]

Replace ==
  /\ trial.stage = "live"
  /\ \E key \in {Owner, Guest} :
      LET accepted == IF key = Owner THEN ~RefuseOwner ELSE ShareGrant
      IN trial' = [trial EXCEPT !.stage = "reconnecting", !.claimant = key,
                    !.holders = IF ~accepted THEN @ ELSE IF KeepBoth THEN {1, 2} ELSE {2}]

\* Dense document clocks (the implementation counts presence on the live
\* socket too). Try gaps and stale clocks even though the wire is FIFO.
Receive(n, kind, heard, full) ==
  /\ trial.stage = "live"
  /\ LET next == Len(trial.clocks) + 1
         actual == IF n = 1 THEN Taken(kind) ELSE Second
         claimed == IF (kind = "partial" /\ CountPartial) \/ (kind = "rebase" /\ CountRebase)
                    THEN First ELSE actual
         forget == heard = 1 \/ AssumeHeard \/ (CoverDiscard /\ trial.kind = "discard")
         old == IF next = 2 /\ forget THEN <<First>> ELSE trial.proof
     IN /\ next <= 2
        /\ heard < next
        /\ ~full \/ kind # "full"
        /\ ~trial.full \/ Overflow
        /\ n = next \/ (SkipAhead /\ n > next) \/ (Rewind /\ n < next)
        /\ n = 1 \/ kind = "full"
        /\ trial' = [trial EXCEPT
             !.clocks = Append(@, n), !.writes = Append(@, actual),
             !.proof = Append(old, claimed), !.heard = heard, !.full = full,
             !.kind = IF n = 1 THEN kind ELSE @,
             !.stream = IF TrustPushId THEN <<"device", 2>> ELSE Owner]

\* Only a stream snapshot needs a fresh handshake to recover its clock.
\* A legacy client can continue on its original socket without receipts.
Resume ==
  /\ trial.stage = "live" /\ trial.clocks = <<1>> /\ ~trial.full
  /\ \/ trial' = [trial EXCEPT !.stage = "resumed",
                   !.writes = IF ResumeWithoutClock THEN Append(@, Second) ELSE @]
     \/ trial' = [trial EXCEPT !.stage = "legacy",
                   !.writes = IF RefuseLegacy THEN @ ELSE Append(@, Second),
                   !.clocks = Append(@, 2)]

\* Drop any suffix of pushes and any suffix of their replies. Connect may
\* itself be lost repeatedly (stuttering). Restart preserves the same proof.
\* SQLite keeps the last 256 writing identities per board. At 256 newer
\* identities the receipt is absent and only the library's squashed diff
\* remains. Once and NoLostInk for receipts assume retention, not eviction.
Recover ==
  /\ trial.stage = "reconnecting" /\ trial.claimant = Owner
  /\ \E heard \in trial.heard..Len(trial.writes), newer \in {255, 256},
        cancel \in SUBSET (First \cup Second), later \in {{}, {"x"}, {"y"}, {"z"}} :
      LET retained == newer < 256
          outstanding == (heard + 1)..2
          answered == outstanding \cap DOMAIN trial.writes
          changes == UNION {Offered[i] : i \in outstanding}
          written == UNION {trial.writes[i] : i \in answered}
          proven == IF (~retained /\ ~UseExpired) \/ (ForgetCut /\ trial.kind # "full")
                    THEN {} ELSE UNION {trial.proof[i] : i \in answered}
          net == changes \ cancel
          \* Replay over the hydrated room even if another writer moved the
          \* same record. An undo of a committed effect is itself a new edit.
          redo == net \ proven
          undo == cancel \cap proven
      IN trial' = [trial EXCEPT !.stage = "replayed",
                   !.actual = written, !.retained = retained,
                   !.net = net, !.later = later,
                   !.redo = IF FilterOffline THEN redo \ later ELSE redo,
                   !.undo = IF FilterUndo THEN undo \ later ELSE undo]

TrialNext ==
  /\ UNCHANGED base
  /\ \/ Bind \/ Replace
     \/ \E n \in 1..2, k \in Outcomes, h \in 0..1, f \in BOOLEAN : Receive(n, k, h, f)
     \/ Recover \/ Resume
     \/ trial.stage \in {"replayed", "resumed", "legacy"} /\ UNCHANGED trial
     \/ trial.stage = "reconnecting" /\ trial.claimant = Guest /\ UNCHANGED trial

Next == (trial = Idle /\ BaseNext /\ UNCHANGED trial) \/ TrialNext

Bounded == [][trial.full => UNCHANGED trial.writes]_vars
Clocked == Len(trial.writes) = Len(trial.clocks)
Ordered == trial.clocks \in {<<>>, <<1>>, <<1, 2>>}
Owned ==
  /\ trial.stream = Owner
  /\ trial.holders = IF trial.stage \in {"reconnecting", "replayed"} /\ trial.claimant = Owner
                     THEN {2} ELSE {1}
Replay ==
  trial.stage = "replayed" =>
    IF trial.retained
    THEN /\ trial.redo = trial.net \ trial.actual
         /\ trial.undo = trial.actual \ trial.net
         /\ trial.redo \cap trial.actual = {}
    ELSE trial.redo = trial.net /\ trial.undo = {}

Spec ==
  /\ Init /\ [][Next]_vars
  /\ WF_base(PushAny) /\ WF_base(Commit) /\ WF_base(Ack) /\ WF_base(Reconnect)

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
