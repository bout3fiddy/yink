----------------------------- MODULE Rendezvous -----------------------------
\* A blind rendezvous worker passes offers and serves the checked app.
\* It keeps no device list: the Mac alone judges who may come in.
\* Each wake advances the stream-id epoch so post-sleep streams never collide
\* with in-flight work or late replies on the Mac's socket.
\* An oversized frame closes its socket instead of removing a stream.
EXTENDS Naturals, FiniteSets
CONSTANTS MaxEpoch, MaxSeq, KeepList, ResetIds, DropStreamOnly,
          KeepMacOnOversize, ServeUnchecked
VARIABLES mac_up, app_named, epoch, seq, paired, cache, saved,
          worker_http, mac_http, in_flight, worker_live, visitor_ws, fault
vars == <<mac_up, app_named, epoch, seq, paired, cache, saved,
          worker_http, mac_http, in_flight, worker_live, visitor_ws, fault>>

\* Stream id: epoch * MaxSeq + s (1..(MaxEpoch+1)*MaxSeq), disjoint across epochs.
Id(e, s) == e * MaxSeq + s
AllIds == 1..((MaxEpoch + 1) * MaxSeq)

ClearStreams ==
    /\ worker_http' = {} /\ mac_http' = {} /\ in_flight' = {}
    /\ worker_live' = {} /\ visitor_ws' = {}

Init ==
    /\ mac_up = FALSE /\ app_named = FALSE /\ epoch = 0 /\ seq = 0
    /\ paired = TRUE
    /\ cache = IF KeepList THEN "paired" ELSE "none"
    /\ saved = IF KeepList THEN "paired" ELSE "none"
    /\ worker_http = {} /\ mac_http = {} /\ in_flight = {}
    /\ worker_live = {} /\ visitor_ws = {}
    /\ fault = "none"

\* Mac connects fresh: previous streams end, epoch starts at 0.
MacOpen ==
    /\ mac_up' = TRUE /\ app_named' = FALSE /\ epoch' = 0 /\ seq' = 0
    /\ ClearStreams
    /\ UNCHANGED <<paired, cache, saved, fault>>

\* Mac names its verified build once on this connection.
NameApp ==
    /\ mac_up /\ ~app_named /\ app_named' = TRUE
    /\ UNCHANGED <<mac_up, epoch, seq, paired, cache, saved,
                   worker_http, mac_http, in_flight, worker_live, visitor_ws, fault>>

\* Mac disconnects cleanly: all streams and visitor sockets close.
MacClose ==
    /\ mac_up /\ mac_up' = FALSE /\ app_named' = FALSE /\ epoch' = 0 /\ seq' = 0
    /\ ClearStreams
    /\ UNCHANGED <<paired, cache, saved, fault>>

\* Mac revokes the device. A worker keeping a cached list may fail to persist
\* the revocation to durable storage.
Revoke ==
    /\ paired /\ paired' = FALSE
    /\ IF KeepList
       THEN /\ cache' = "revoked"
            /\ saved' \in {"revoked", saved}
       ELSE UNCHANGED <<cache, saved>>
    /\ UNCHANGED <<mac_up, app_named, epoch, seq,
                   worker_http, mac_http, in_flight, worker_live, visitor_ws, fault>>

\* Worker sleeps and wakes (hibernation): HTTP streams drop, Mac socket and
\* surviving live sockets stay open, epoch advances (or Mac drops when exhausted).
Sleep ==
    /\ mac_up
    /\ IF ~ResetIds /\ epoch = MaxEpoch
       THEN /\ mac_up' = FALSE /\ app_named' = FALSE /\ epoch' = 0 /\ seq' = 0
            /\ ClearStreams
            /\ cache' = IF KeepList THEN saved ELSE cache
            /\ UNCHANGED <<paired, saved, fault>>
       ELSE /\ worker_http' = {}
            /\ epoch' = IF ResetIds THEN 0 ELSE epoch + 1
            /\ seq' = IF ResetIds /\ worker_live # {} THEN seq ELSE 0
            /\ cache' = IF KeepList THEN saved ELSE cache
            /\ UNCHANGED <<mac_up, app_named, paired, saved,
                           mac_http, in_flight, worker_live, visitor_ws, fault>>

\* Visitor sends an offer or page request.
VisitHttp ==
    /\ mac_up /\ seq < MaxSeq
    /\ IF KeepList
       THEN /\ cache = "paired"
            /\ LET id == Id(epoch, seq + 1)
                   hit == id \in (mac_http \cup in_flight \cup worker_live)
               IN /\ seq' = seq + 1
                  /\ worker_http' = worker_http \cup {id}
                  /\ mac_http' = mac_http \cup {id}
                  /\ fault' = IF ~paired THEN "stale_admit"
                              ELSE IF hit THEN "id_collision"
                              ELSE fault
            /\ UNCHANGED <<mac_up, app_named, epoch, paired, cache, saved,
                           in_flight, worker_live, visitor_ws>>
       ELSE /\ LET id == Id(epoch, seq + 1)
                   hit == id \in (mac_http \cup in_flight \cup worker_live)
               IN /\ seq' = seq + 1
                  /\ worker_http' = worker_http \cup {id}
                  /\ mac_http' = mac_http \cup {id}
                  /\ fault' = IF hit THEN "id_collision" ELSE fault
                  /\ UNCHANGED <<mac_up, app_named, epoch, paired, cache, saved,
                                 in_flight, worker_live, visitor_ws>>

\* Visitor opens a live WebSocket (legacy non-direct Mac).
VisitLive ==
    /\ mac_up /\ seq < MaxSeq /\ paired
    /\ LET id == Id(epoch, seq + 1)
           hit == id \in (mac_http \cup in_flight \cup worker_live)
       IN /\ seq' = seq + 1
          /\ worker_live' = worker_live \cup {id}
          /\ visitor_ws' = visitor_ws \cup {id}
          /\ fault' = IF hit THEN "id_collision" ELSE fault
          /\ UNCHANGED <<mac_up, app_named, epoch, paired, cache, saved,
                         worker_http, mac_http, in_flight>>

\* Mac answers an HTTP stream onto the wire.
MacReply(id) ==
    /\ mac_up /\ id \in mac_http
    /\ mac_http' = mac_http \ {id}
    /\ in_flight' = in_flight \cup {id}
    /\ UNCHANGED <<mac_up, app_named, epoch, seq, paired, cache, saved,
                   worker_http, worker_live, visitor_ws, fault>>

\* Worker delivers an in-flight Mac reply (or ignores a stale pre-sleep reply).
DeliverReply(id) ==
    /\ mac_up /\ id \in in_flight
    /\ in_flight' = in_flight \ {id}
    /\ worker_http' = worker_http \ {id}
    /\ fault' = IF id \in worker_live THEN "id_collision" ELSE fault
    /\ UNCHANGED <<mac_up, app_named, epoch, seq, paired, cache, saved,
                   mac_http, worker_live, visitor_ws>>

\* Visitor closes its own WebSocket cleanly.
VisitorClose(id) ==
    /\ id \in visitor_ws
    /\ visitor_ws' = visitor_ws \ {id}
    /\ worker_live' = worker_live \ {id}
    /\ UNCHANGED <<mac_up, app_named, epoch, seq, paired, cache, saved,
                   worker_http, mac_http, in_flight, fault>>

\* Visitor sends an oversized frame: closes its socket and removes the stream.
VisitorOversize(id) ==
    /\ id \in visitor_ws
    /\ worker_live' = worker_live \ {id}
    /\ visitor_ws' = IF DropStreamOnly THEN visitor_ws ELSE visitor_ws \ {id}
    /\ UNCHANGED <<mac_up, app_named, epoch, seq, paired, cache, saved,
                   worker_http, mac_http, in_flight, fault>>

\* Mac sends an oversized frame: closes the Mac socket and all visitor sockets.
MacOversize ==
    /\ mac_up
    /\ IF KeepMacOnOversize
       THEN /\ worker_live # {}
            /\ \E id \in worker_live :
                 /\ worker_live' = worker_live \ {id}
                 /\ visitor_ws' = visitor_ws \ {id}
            /\ fault' = "mac_kept"
            /\ UNCHANGED <<mac_up, app_named, epoch, seq, paired, cache, saved,
                           worker_http, mac_http, in_flight>>
       ELSE /\ mac_up' = FALSE /\ app_named' = FALSE /\ epoch' = 0 /\ seq' = 0
            /\ ClearStreams
            /\ UNCHANGED <<paired, cache, saved, fault>>

\* Worker serves the checked app only once the Mac has named its verified build.
ServeApp ==
    /\ mac_up /\ (app_named \/ ServeUnchecked)
    /\ fault' = IF ~app_named THEN "unchecked_app" ELSE fault
    /\ UNCHANGED <<mac_up, app_named, epoch, seq, paired, cache, saved,
                   worker_http, mac_http, in_flight, worker_live, visitor_ws>>

Next ==
    \/ MacOpen \/ NameApp \/ MacClose \/ Revoke \/ Sleep
    \/ VisitHttp \/ VisitLive \/ MacOversize \/ ServeApp
    \/ \E id \in AllIds : MacReply(id) \/ DeliverReply(id)
                          \/ VisitorClose(id) \/ VisitorOversize(id)

Spec == Init /\ [][Next]_vars

MacAlone == fault # "stale_admit"
DisjointIds == fault # "id_collision"
SocketsTracked == visitor_ws \subseteq worker_live /\ (~mac_up => visitor_ws = {})
MacOversizeCloses == fault # "mac_kept"
CheckedApp == fault # "unchecked_app"
BlindWorker == ~KeepList => (cache = "none" /\ saved = "none")
Bounded == epoch <= MaxEpoch /\ seq <= MaxSeq
=============================================================================
