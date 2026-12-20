--------------------------- MODULE FollowEpoch ---------------------------
EXTENDS Naturals
\* Recovery of a damaged or oversized follow.state resets host version and
\* place/draft sequences to zero under a fresh epoch (src/server/follow_store.ts,
\* src/server/http_follow.ts, src/client/follow_client.ts). Clients send their
\* current epoch on long-polls, advance and reset sequence watermarks on a new
\* epoch, and ignore delayed replies from retired epochs or older versions.
CONSTANTS IgnoreEpochReset, IgnoreEpochOnPoll, KeepOldSeq, AcceptRetiredEpoch
VARIABLES host_epoch, host_ver, host_seq,
          client_epoch, client_ver, client_seq, retired,
          inflight, missed_poll, rolled_back
vars == <<host_epoch, host_ver, host_seq,
          client_epoch, client_ver, client_seq, retired,
          inflight, missed_poll, rolled_back>>

Epochs == {1, 2}
MaxVer == 2
MaxSeq == 2

Init ==
    /\ host_epoch = 1
    /\ host_ver = 0
    /\ host_seq = 0
    /\ client_epoch = 0
    /\ client_ver = 0
    /\ client_seq = 0
    /\ retired = {}
    /\ inflight = {<<1, 0, 0>>}
    /\ missed_poll = FALSE
    /\ rolled_back = FALSE

\* Host applies a place or read/draft patch in its current epoch.
HostWrite(is_place) ==
    /\ host_ver < MaxVer
    /\ host_ver' = host_ver + 1
    /\ host_seq' = IF is_place /\ host_seq < MaxSeq THEN host_seq + 1 ELSE host_seq
    /\ inflight' = inflight \cup {<<host_epoch, host_ver', host_seq'>>}
    /\ UNCHANGED <<host_epoch, client_epoch, client_ver, client_seq, retired,
                   missed_poll, rolled_back>>

\* Host restarts on a damaged/oversized follow.state: version and seq reset under epoch 2.
HostRecover ==
    /\ host_epoch = 1
    /\ host_ver > 0
    /\ host_epoch' = 2
    /\ host_ver' = 0
    /\ host_seq' = 0
    /\ inflight' = inflight \cup {<<2, 0, 0>>}
    /\ UNCHANGED <<client_epoch, client_ver, client_seq, retired, missed_poll, rolled_back>>

\* Client polls /api/follow?since=client_ver&epoch=client_epoch.
ClientPoll ==
    /\ client_epoch # 0
    /\ LET same_epoch == (client_epoch = host_epoch) \/ IgnoreEpochOnPoll
           unchanged == (client_ver = host_ver) /\ same_epoch
       IN /\ IF unchanged THEN
               /\ missed_poll' = (missed_poll \/ (client_epoch # host_epoch))
               /\ UNCHANGED inflight
             ELSE
               /\ inflight' = inflight \cup {<<host_epoch, host_ver, host_seq>>}
               /\ UNCHANGED missed_poll
    /\ UNCHANGED <<host_epoch, host_ver, host_seq,
                   client_epoch, client_ver, client_seq, retired, rolled_back>>

\* Client ingests any in-flight GET/POST snapshot (may arrive out of order across epochs).
ClientIngest(e, v, s) ==
    /\ <<e, v, s>> \in inflight
    /\ LET latest_recovered == (e = host_epoch /\ v = host_ver /\ s = host_seq /\ e # client_epoch)
       IN IF e \in retired /\ ~AcceptRetiredEpoch THEN
            UNCHANGED vars
          ELSE IF client_epoch # 0 /\ e # client_epoch /\ ~IgnoreEpochReset THEN
            /\ retired' = retired \cup {client_epoch}
            /\ client_epoch' = e
            /\ client_ver' = v
            /\ client_seq' = IF KeepOldSeq /\ s <= client_seq THEN client_seq ELSE s
            /\ rolled_back' = (rolled_back \/ (e \in retired))
            /\ UNCHANGED <<host_epoch, host_ver, host_seq, inflight, missed_poll>>
          ELSE IF client_epoch = 0 \/ v >= client_ver THEN
            /\ client_epoch' = IF client_epoch = 0 THEN e ELSE client_epoch
            /\ client_ver' = v
            /\ client_seq' = IF s > client_seq THEN s ELSE client_seq
            /\ UNCHANGED <<host_epoch, host_ver, host_seq, retired,
                           inflight, missed_poll, rolled_back>>
          ELSE
            /\ missed_poll' = (missed_poll \/ latest_recovered)
            /\ UNCHANGED <<host_epoch, host_ver, host_seq,
                           client_epoch, client_ver, client_seq, retired, inflight, rolled_back>>

Next ==
    \/ HostWrite(TRUE)
    \/ HostWrite(FALSE)
    \/ HostRecover
    \/ ClientPoll
    \/ \E msg \in inflight : ClientIngest(msg[1], msg[2], msg[3])

Spec == Init /\ [][Next]_vars

NoMissedRecovery == ~missed_poll
NoRollback == ~rolled_back
NoStaleSameEpoch ==
    (client_epoch = host_epoch /\ client_ver = host_ver) => client_seq = host_seq
=============================================================================
