------------------------------ MODULE Clock ------------------------------
EXTENDS Naturals
\* Clock and counter rules: elapsed (monotonic) time for how long, wall time for
\* dates only, and a strictly increasing counter for order. The wall clock may
\* step forward or backward at any moment without moving elapsed time or timers.
CONSTANTS OrderByWall, RepairLocalOnly, DropSeqOnWriteFail, SkipTopSeq, SplitEqualOnCompact,
          IgnoreCompactWriteFail, LeaseByWall, SkipInboundCheck, DeadlineByWall,
          SkipOutboundCheck, CodeByWall
VARIABLES subject, elapsed, wall, counter,
          pre, admit, post,
          cCurr, cPeer, cNew, cOrig,
          lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
          dirty, saveDeadline, deadlineBroken,
          code, codeStart, codeEnd, codeSeen, codeBad
vars == <<subject, elapsed, wall, counter,
          pre, admit, post,
          cCurr, cPeer, cNew, cOrig,
          lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
          dirty, saveDeadline, deadlineBroken,
          code, codeStart, codeEnd, codeSeen, codeBad>>

ElapsedMax == 3
WallMax == 4
Span == 2

Init ==
  /\ subject \in {"order", "compact", "lease", "save", "code"}
  /\ elapsed = 0 /\ wall = 2 /\ counter = 0
  /\ pre = 0 /\ admit = 0 /\ post = 0
  /\ cCurr = 0 /\ cPeer = 0 /\ cNew = 0 /\ cOrig = "none"
  /\ lease = "none" /\ leaseStart = 0 /\ leaseEnd = 0 /\ timerAt = 0
  /\ socket = "none" /\ inboundBad = FALSE /\ outboundBad = FALSE
  /\ dirty = FALSE /\ saveDeadline = 0 /\ deadlineBroken = FALSE
  /\ code = "none" /\ codeStart = 0 /\ codeEnd = 0 /\ codeSeen = FALSE /\ codeBad = FALSE

\* Real time advances elapsed and wall together. OS clock corrections move only wall.
Tick ==
  /\ elapsed < ElapsedMax
  /\ elapsed' = elapsed + 1
  /\ wall' = IF wall < WallMax THEN wall + 1 ELSE WallMax
  /\ UNCHANGED <<subject, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

WallStep ==
  /\ \E w \in 0..WallMax : w # wall /\ wall' = w
  /\ UNCHANGED <<subject, elapsed, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

\* Order: entries across scopes share one strictly increasing counter, even if the
\* persisted counter is damaged or cleared between operations, or hits the top rank.
OrderCap == 2

OrderMax ==
  LET high == IF pre > admit THEN pre ELSE admit
  IN IF counter > high THEN counter ELSE high

OrderBase ==
  IF RepairLocalOnly THEN counter
  ELSE IF SkipTopSeq THEN
    LET cap_pre == IF pre < OrderCap THEN pre ELSE 0
        cap_admit == IF admit < OrderCap THEN admit ELSE 0
        cap_ctr == IF counter < OrderCap THEN counter ELSE 0
        high == IF cap_pre > cap_admit THEN cap_pre ELSE cap_admit
    IN IF cap_ctr > high THEN cap_ctr ELSE high
  ELSE OrderMax

CorruptCounter ==
  /\ subject = "order" /\ counter > 0
  /\ counter' = 0
  /\ UNCHANGED <<subject, elapsed, wall, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

PostPre ==
  /\ subject = "order" /\ pre = 0 /\ admit = 0
  /\ counter' = OrderBase + 1
  /\ pre' = IF OrderByWall THEN wall + 1 ELSE counter'
  /\ UNCHANGED <<subject, elapsed, wall, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

AdmitOrder ==
  /\ subject = "order" /\ admit = 0
  /\ counter' = OrderBase + 1
  /\ admit' = IF OrderByWall THEN wall + 1 ELSE counter'
  /\ UNCHANGED <<subject, elapsed, wall, pre, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

PostPost ==
  /\ subject = "order" /\ admit # 0 /\ post = 0
  /\ \E persisted \in BOOLEAN :
       LET next == OrderBase + 1
       IN /\ counter' = IF persisted THEN next ELSE counter
          /\ post' = IF OrderByWall THEN wall + 1
                     ELSE IF ~persisted /\ DropSeqOnWriteFail THEN 1
                     ELSE next
  /\ UNCHANGED <<subject, elapsed, wall, pre, admit, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

\* Compaction: when stored sequences hit OrderCap, dense renumbering into 1..K keeps every
\* strict and equal relation among existing entries while placing the new entry above all.
OrderRel(a, b) == IF a < b THEN "lt" ELSE IF a > b THEN "gt" ELSE "eq"

SeedCompact ==
  /\ subject = "compact" /\ cCurr = 0 /\ cPeer = 0
  /\ \E s1, s2 \in 1..OrderCap :
       /\ (s1 = OrderCap \/ s2 = OrderCap)
       /\ cCurr' = s1 /\ cPeer' = s2 /\ cOrig' = OrderRel(s1, s2)
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cNew,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

CompactKeep ==
  /\ subject = "compact" /\ cCurr # 0 /\ cNew = 0
  /\ \E peerWritable \in BOOLEAN :
       IF peerWritable THEN
         IF cCurr < cPeer THEN
           /\ cCurr' = 1 /\ cPeer' = 2 /\ cNew' = 3
         ELSE IF cCurr > cPeer THEN
           /\ cPeer' = 1 /\ cCurr' = 2 /\ cNew' = 3
         ELSE IF SplitEqualOnCompact THEN
           /\ cCurr' = 1 /\ cPeer' = 2 /\ cNew' = 3
         ELSE
           /\ cCurr' = 1 /\ cPeer' = 1 /\ cNew' = 2
       ELSE IF IgnoreCompactWriteFail THEN
         /\ cCurr' = 1 /\ cPeer' = cPeer /\ cNew' = IF cCurr = cPeer THEN 2 ELSE 3
       ELSE
         \* Unwritable peer: leave existing ranks untouched and advance generation above OrderCap.
         /\ cCurr' = cCurr /\ cPeer' = cPeer /\ cNew' = OrderCap + 1
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

\* Leases: duration and timer share monotonic elapsed time; inbound and outbound
\* socket edges check the same clock in case the timer has not yet run.
LeaseNow == IF LeaseByWall THEN wall ELSE elapsed
LeaseHolds == lease = "live" /\ LeaseNow < leaseEnd
TrueLive == lease # "none" /\ elapsed < leaseStart + Span

LeaseAdmit ==
  /\ subject = "lease" /\ lease = "none"
  /\ lease' = "live" /\ leaseStart' = elapsed
  /\ leaseEnd' = LeaseNow + Span /\ timerAt' = elapsed + Span
  /\ socket' = "open"
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

TimerFire ==
  /\ subject = "lease" /\ lease = "live" /\ elapsed >= timerAt
  /\ IF LeaseHolds THEN UNCHANGED <<lease, socket>>
     ELSE /\ lease' = "ended" /\ socket' = "closed"
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 leaseStart, leaseEnd, timerAt, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

Inbound ==
  /\ subject = "lease" /\ socket = "open"
  /\ IF SkipInboundCheck \/ LeaseHolds THEN
       /\ inboundBad' = (inboundBad \/ ~TrueLive)
       /\ UNCHANGED <<lease, socket>>
     ELSE
       /\ lease' = "ended" /\ socket' = "closed" /\ UNCHANGED inboundBad
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 leaseStart, leaseEnd, timerAt, outboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

Outbound ==
  /\ subject = "lease" /\ socket = "open"
  /\ IF SkipOutboundCheck \/ LeaseHolds THEN
       /\ outboundBad' = (outboundBad \/ ~TrueLive)
       /\ UNCHANGED <<lease, socket>>
     ELSE
       /\ lease' = "ended" /\ socket' = "closed" /\ UNCHANGED outboundBad
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 leaseStart, leaseEnd, timerAt, inboundBad,
                 dirty, saveDeadline, deadlineBroken,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

\* Dirty-save deadline: bounded delay measured on elapsed time never moves past now + Span.
SaveNow == IF DeadlineByWall THEN wall ELSE elapsed

Edit ==
  /\ subject = "save"
  /\ IF ~dirty THEN
       /\ dirty' = TRUE /\ saveDeadline' = SaveNow + Span /\ UNCHANGED deadlineBroken
     ELSE
       /\ deadlineBroken' = (deadlineBroken \/ saveDeadline > SaveNow + Span)
       /\ UNCHANGED <<dirty, saveDeadline>>
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 code, codeStart, codeEnd, codeSeen, codeBad>>

Save ==
  /\ subject = "save" /\ dirty
  /\ dirty' = FALSE /\ saveDeadline' = 0
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 deadlineBroken, code, codeStart, codeEnd, codeSeen, codeBad>>

\* Pairing codes: elapsed lifetime and permanent expiry across wall-clock steps.
CodeNow == IF CodeByWall THEN wall ELSE elapsed

MintCode ==
  /\ subject = "code" /\ code = "none"
  /\ code' = "live" /\ codeStart' = elapsed /\ codeEnd' = CodeNow + Span
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken, codeSeen, codeBad>>

CheckCode ==
  /\ subject = "code" /\ code = "live" /\ CodeNow >= codeEnd
  /\ codeSeen' = TRUE
  /\ codeBad' = (codeBad \/ elapsed < codeStart + Span)
  /\ code' = IF CodeByWall THEN code ELSE "expired"
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken, codeStart, codeEnd>>

RedeemCode ==
  /\ subject = "code" /\ code = "live"
  /\ IF CodeNow < codeEnd THEN
       /\ codeBad' = (codeBad \/ codeSeen \/ elapsed >= codeStart + Span)
       /\ code' = "none"
     ELSE
       /\ codeBad' = (codeBad \/ elapsed < codeStart + Span)
       /\ code' = "expired"
  /\ UNCHANGED <<subject, elapsed, wall, counter, pre, admit, post, cCurr, cPeer, cNew, cOrig,
                 lease, leaseStart, leaseEnd, timerAt, socket, inboundBad, outboundBad,
                 dirty, saveDeadline, deadlineBroken, codeStart, codeEnd, codeSeen>>

Next ==
  \/ Tick \/ WallStep
  \/ CorruptCounter \/ PostPre \/ AdmitOrder \/ PostPost
  \/ SeedCompact \/ CompactKeep
  \/ LeaseAdmit \/ TimerFire \/ Inbound \/ Outbound
  \/ Edit \/ Save
  \/ MintCode \/ CheckCode \/ RedeemCode

Spec == Init /\ [][Next]_vars

Visible(s) == IF OrderByWall THEN s >= admit ELSE s > admit

OrderScoped ==
  (subject = "order" /\ admit # 0) =>
    /\ (pre # 0 => ~Visible(pre))
    /\ (post # 0 => Visible(post))

CompactOrder ==
  (subject = "compact" /\ cNew # 0) =>
    /\ cNew > cCurr /\ cNew > cPeer
    /\ OrderRel(cCurr, cPeer) = cOrig

FullLease ==
  (subject = "lease" /\ (lease = "ended" \/ socket = "closed")) =>
    elapsed >= leaseStart + Span

NoExpiredWrite == ~inboundBad
NoExpiredRead == ~outboundBad
SaveDeadlineOk == ~deadlineBroken
CodeExpiry == ~codeBad /\ (code = "expired" => elapsed >= codeStart + Span)

ElapsedMonotonic == [][elapsed' >= elapsed]_vars
CodeTerminal == [][code = "expired" => code' = "expired"]_vars
=============================================================================
