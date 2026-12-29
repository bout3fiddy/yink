------------------------------ MODULE BoardFile ------------------------------
EXTENDS Naturals
CONSTANTS MaxWrites, MaxSwitches,
          IgnoreStamp, AckUnmirrored, RefuseAfterMirror, SplitImport, RemoveOld
VARIABLES board, filed, stamp, old, kept, running, phase, view, pending,
          shown, refused, used, switches
vars == <<board, filed, stamp, old, kept, running, phase, view, pending,
          shown, refused, used, switches>>

Served == IF running = "new" THEN view ELSE IF kept THEN old ELSE {}
Current == filed /\ (IgnoreStamp \/ stamp = old)

Init == /\ board = {} /\ filed = FALSE /\ stamp = {} /\ old = {} /\ kept = TRUE
        /\ running = "old" /\ phase = "idle" /\ view = {} /\ pending = 0
        /\ shown = {} /\ refused = {} /\ used = 0 /\ switches = 0

OldWrite ==
    /\ running = "old" /\ phase = "idle" /\ kept /\ used < MaxWrites
    /\ used' = used + 1 /\ old' = old \cup {used + 1} /\ shown' = shown \cup {used + 1}
    /\ UNCHANGED <<board, filed, stamp, kept, running, phase, view, pending, refused, switches>>
OldOpen ==
    /\ running = "old" /\ phase = "opening" /\ phase' = "idle"
    /\ shown' = shown \cup (IF kept THEN old ELSE {})
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, view, pending, refused, used,
                   switches>>
OldCrash ==
    /\ running = "old" /\ phase = "idle" /\ phase' = "opening"
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, view, pending, shown, refused,
                   used, switches>>

Open ==
    /\ running = "new" /\ phase = "opening" /\ phase' = "idle"
    /\ view' = IF Current THEN board ELSE IF kept THEN old ELSE {}
    /\ shown' = shown \cup view'
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, pending, refused, used, switches>>
Write ==
    /\ running = "new" /\ phase = "idle" /\ used < MaxWrites
    /\ used' = used + 1 /\ pending' = used + 1 /\ phase' = "writing"
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, view, shown, refused, switches>>
Refuse ==
    /\ \/ phase = "writing"
       \/ RefuseAfterMirror /\ phase = "mirrored"
    /\ refused' = refused \cup {pending} /\ pending' = 0 /\ phase' = "idle"
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, view, shown, used, switches>>
Mirror ==
    /\ phase = "writing" /\ ~AckUnmirrored
    /\ old' = (IF kept THEN view \cup {pending} ELSE old) /\ phase' = "mirrored"
    /\ UNCHANGED <<board, filed, stamp, kept, running, view, pending, shown, refused, used,
                   switches>>
Commit ==
    /\ \/ phase = "mirrored"
       \/ AckUnmirrored /\ phase = "writing"
    /\ stamp' = old /\ filed' = TRUE /\ kept' = (kept /\ ~RemoveOld)
    /\ IF SplitImport
       THEN board' = board /\ phase' = "stamped"
       ELSE board' = view \cup {pending} /\ phase' = "committed"
    /\ UNCHANGED <<old, running, view, pending, shown, refused, used, switches>>
Rows ==
    /\ phase = "stamped" /\ board' = view \cup {pending} /\ phase' = "committed"
    /\ UNCHANGED <<filed, stamp, old, kept, running, view, pending, shown, refused, used,
                   switches>>
Ack ==
    /\ phase = "committed" /\ phase' = IF AckUnmirrored THEN "unmirrored" ELSE "idle"
    /\ view' = view \cup {pending} /\ shown' = shown \cup {pending} /\ pending' = 0
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, refused, used, switches>>
MirrorLate ==
    /\ phase = "unmirrored" /\ phase' = "idle"
    /\ old' = (IF kept THEN board ELSE old) /\ stamp' = old'
    /\ UNCHANGED <<board, filed, kept, running, view, pending, shown, refused, used,
                   switches>>
Crash ==
    /\ running = "new" /\ phase # "opening" /\ phase' = "opening" /\ pending' = 0
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, view, shown, refused, used,
                   switches>>

Downgrade ==
    /\ running = "new" /\ switches < MaxSwitches
    /\ running' = "old" /\ phase' = "opening" /\ pending' = 0 /\ switches' = switches + 1
    /\ UNCHANGED <<board, filed, stamp, old, kept, view, shown, refused, used>>
Upgrade ==
    /\ running = "old" /\ switches < MaxSwitches
    /\ running' = "new" /\ phase' = "opening" /\ switches' = switches + 1
    /\ UNCHANGED <<board, filed, stamp, old, kept, view, pending, shown, refused, used>>

Next == \/ OldWrite \/ OldOpen \/ OldCrash \/ Open \/ Write \/ Refuse \/ Mirror \/ Commit
        \/ Rows \/ Ack \/ MirrorLate \/ Crash \/ Downgrade \/ Upgrade
Spec == Init /\ [][Next]_vars /\ WF_vars(Open) /\ WF_vars(OldOpen)

NothingLost == phase = "idle" => shown \subseteq Served
NoGhost == shown \cap refused = {}
Opens == (phase = "opening") ~> (phase = "idle")
=============================================================================
