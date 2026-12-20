--------------------------- MODULE FollowEpoch ---------------------------
EXTENDS Naturals
\* Recovery of a damaged or oversized follow.state resets host version and
\* place/draft sequences to zero under a fresh epoch (src/server/follow_store.ts,
\* src/server/http_follow.ts, src/client/follow_client.ts). Clients send their
\* current epoch on long-polls, advance and reset sequence watermarks on a new
\* epoch, and ignore delayed replies from retired epochs, legacy pre-epoch
\* states after seeing an epoch, earlier in-flight GET/POST replies from skipped
\* epochs, or older versions.
CONSTANTS IgnoreEpochReset, IgnoreEpochOnPoll, KeepOldSeq, AcceptRetiredEpoch,
          AcceptLegacyAfterEpoch, AcceptSkippedEpoch, AcceptSkippedPost
VARIABLES host_epoch, host_ver, host_seq,
          client_epoch, client_ver, client_seq, retired,
          get_msg, post_msg, missed_poll, rolled_back
vars == <<host_epoch, host_ver, host_seq,
          client_epoch, client_ver, client_seq, retired,
          get_msg, post_msg, missed_poll, rolled_back>>

\* 0 = uninitialized client; 1 = legacy pre-epoch (no epoch); 2, 3, 4 = stamped epochs.
MaxVer == 2
MaxSeq == 2
None == <<0, 0, 0, 0>>
EpochOf(e) == IF e >= 2 THEN e ELSE 1

Init ==
    /\ host_epoch \in {1, 2}
    /\ host_ver = 0
    /\ host_seq = 0
    /\ client_epoch = 0
    /\ client_ver = 0
    /\ client_seq = 0
    /\ retired = {}
    /\ get_msg = None
    /\ post_msg = None
    /\ missed_poll = FALSE
    /\ rolled_back = FALSE

\* Another device applies a place or read/draft patch in the host's current epoch.
HostWrite(is_place) ==
    /\ host_ver < MaxVer
    /\ host_ver' = host_ver + 1
    /\ host_seq' = IF is_place /\ host_seq < MaxSeq THEN host_seq + 1 ELSE host_seq
    /\ UNCHANGED <<host_epoch, client_epoch, client_ver, client_seq, retired,
                   get_msg, post_msg, missed_poll, rolled_back>>

\* Host restarts on a damaged/oversized follow.state: version and seq reset under a fresh epoch.
HostRecover ==
    /\ host_epoch \in {1, 2, 3}
    /\ host_ver > 0
    /\ host_epoch' = host_epoch + 1
    /\ host_ver' = 0
    /\ host_seq' = 0
    /\ UNCHANGED <<client_epoch, client_ver, client_seq, retired,
                   get_msg, post_msg, missed_poll, rolled_back>>

\* Client polls /api/follow (initial read when client_epoch = 0, else ?since=&epoch=).
ClientPoll ==
    /\ get_msg = None
    /\ IF client_epoch = 0 THEN
         /\ get_msg' = <<host_epoch, host_ver, host_seq, 1>>
         /\ UNCHANGED missed_poll
       ELSE
         LET same_epoch == (client_epoch = host_epoch) \/ IgnoreEpochOnPoll
             unchanged == (client_ver = host_ver) /\ same_epoch
         IN IF unchanged THEN
              /\ missed_poll' = (missed_poll \/ (client_epoch # host_epoch))
              /\ UNCHANGED get_msg
            ELSE
              /\ get_msg' = <<host_epoch, host_ver, host_seq, EpochOf(client_epoch)>>
              /\ UNCHANGED missed_poll
    /\ UNCHANGED <<host_epoch, host_ver, host_seq,
                   client_epoch, client_ver, client_seq, retired, post_msg, rolled_back>>

\* Client sends a local POST /api/follow (one in flight at a time in FollowHub.drain).
ClientPost(is_place) ==
    /\ post_msg = None
    /\ host_ver < MaxVer
    /\ host_ver' = host_ver + 1
    /\ host_seq' = IF is_place /\ host_seq < MaxSeq THEN host_seq + 1 ELSE host_seq
    /\ post_msg' = <<host_epoch, host_ver', host_seq', EpochOf(client_epoch)>>
    /\ UNCHANGED <<host_epoch, client_epoch, client_ver, client_seq, retired,
                   get_msg, missed_poll, rolled_back>>

\* Shared FollowHub.ingest logic for a GET reply, POST reply, or stale replay.
Ingest(e, v, s, req) ==
    LET latest_recovered == (e = host_epoch /\ v = host_ver /\ s = host_seq /\ e # client_epoch)
        stale_retired == (e \in retired)
        stale_legacy == (client_epoch >= 2 /\ e = 1)
        switching == (client_epoch # 0 /\ e # client_epoch)
        stale_req == (switching /\ EpochOf(client_epoch) # req)
    IN IF (stale_retired /\ ~AcceptRetiredEpoch)
          \/ (stale_legacy /\ ~AcceptLegacyAfterEpoch)
          \/ (stale_req /\ ~AcceptSkippedEpoch) THEN
         UNCHANGED <<client_epoch, client_ver, client_seq, retired, missed_poll, rolled_back>>
       ELSE IF switching /\ ~IgnoreEpochReset THEN
         /\ retired' = IF client_epoch >= 2 THEN retired \cup {client_epoch} ELSE retired
         /\ client_epoch' = e
         /\ client_ver' = v
         /\ client_seq' = IF KeepOldSeq /\ s <= client_seq THEN client_seq ELSE s
         /\ rolled_back' = (rolled_back \/ (e < client_epoch) \/ stale_retired \/ stale_legacy)
         /\ UNCHANGED missed_poll
       ELSE IF client_epoch = 0 \/ v >= client_ver THEN
         /\ client_epoch' = IF client_epoch = 0 THEN e ELSE client_epoch
         /\ client_ver' = v
         /\ client_seq' = IF s > client_seq THEN s ELSE client_seq
         /\ UNCHANGED <<retired, missed_poll, rolled_back>>
       ELSE
         /\ missed_poll' = (missed_poll \/ latest_recovered)
         /\ UNCHANGED <<client_epoch, client_ver, client_seq, retired, rolled_back>>

ClientIngestGet ==
    /\ get_msg # None
    /\ Ingest(get_msg[1], get_msg[2], get_msg[3], get_msg[4])
    /\ get_msg' = None
    /\ UNCHANGED <<host_epoch, host_ver, host_seq, post_msg>>

ClientIngestPost ==
    /\ post_msg # None
    /\ Ingest(
         post_msg[1], post_msg[2], post_msg[3],
         IF AcceptSkippedPost THEN EpochOf(client_epoch) ELSE post_msg[4]
       )
    /\ post_msg' = None
    /\ UNCHANGED <<host_epoch, host_ver, host_seq, get_msg>>

\* Stale cache/proxy replay of a previously retired epoch or pre-epoch legacy state on a fresh poll.
StaleReplay ==
    /\ client_epoch >= 2
    /\ \E e \in (retired \cup {1}) :
         /\ Ingest(e, MaxVer, 0, EpochOf(client_epoch))
         /\ UNCHANGED <<host_epoch, host_ver, host_seq, get_msg, post_msg>>

Next ==
    \/ HostWrite(TRUE)
    \/ HostWrite(FALSE)
    \/ HostRecover
    \/ ClientPoll
    \/ ClientPost(TRUE)
    \/ ClientPost(FALSE)
    \/ ClientIngestGet
    \/ ClientIngestPost
    \/ StaleReplay

Spec == Init /\ [][Next]_vars

NoMissedRecovery == ~missed_poll
NoRollback == ~rolled_back
NoStaleSameEpoch ==
    (client_epoch = host_epoch /\ client_ver = host_ver) => client_seq = host_seq
=============================================================================
