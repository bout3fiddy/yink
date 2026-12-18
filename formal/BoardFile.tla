------------------------------ MODULE BoardFile ------------------------------
EXTENDS Naturals
\* One board kept in two places: the board file, which only this build reads and
\* writes, and the old files, which release 1.13.0 reads and writes and this build
\* keeps current until it is accepted. One release runs at a time, and either may
\* follow the other. A write is a fresh number; a place holds the set of writes in it.
\* This build writes a change to the old files first, then commits it to the board
\* file with a stamp of what the old files now hold, and only then answers. At an
\* opening it reads the board file when every stamp still names its old file, and
\* otherwise reads the old files as they are: the next write then makes the board
\* file from them. A crash can fall between any two steps. A write can be refused
\* (a request key already used, an approval already decided) before anything is
\* written. Assumes atomic file replacement and SQLite commits, and that a stamp
\* names one content (the envelope's size and checksum).
CONSTANTS MaxWrites, MaxSwitches,
          IgnoreStamp, AckUnmirrored, RefuseAfterMirror, SplitImport, RemoveOld
VARIABLES board, filed, stamp, old, kept, running, phase, view, pending,
          shown, refused, used, switches
vars == <<board, filed, stamp, old, kept, running, phase, view, pending,
          shown, refused, used, switches>>

\* What the release running shows once it is open.
Served == IF running = "new" THEN view ELSE IF kept THEN old ELSE {}
Current == filed /\ (IgnoreStamp \/ stamp = old)

Init == /\ board = {} /\ filed = FALSE /\ stamp = {} /\ old = {} /\ kept = TRUE
        /\ running = "old" /\ phase = "idle" /\ view = {} /\ pending = 0
        /\ shown = {} /\ refused = {} /\ used = 0 /\ switches = 0

\* Release 1.13.0 replaces its file whole, then answers.
OldWrite ==
    /\ running = "old" /\ phase = "idle" /\ kept /\ used < MaxWrites
    /\ used' = used + 1 /\ old' = old \cup {used + 1} /\ shown' = shown \cup {used + 1}
    /\ UNCHANGED <<board, filed, stamp, kept, running, phase, view, pending, refused, switches>>
\* With no old files, 1.13.0 has no board to show.
OldOpen ==
    /\ running = "old" /\ phase = "opening" /\ phase' = "idle"
    /\ shown' = shown \cup (IF kept THEN old ELSE {})
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, view, pending, refused, used,
                   switches>>
OldCrash ==
    /\ running = "old" /\ phase = "idle" /\ phase' = "opening"
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, view, pending, shown, refused,
                   used, switches>>

\* Reading writes nothing.
Open ==
    /\ running = "new" /\ phase = "opening" /\ phase' = "idle"
    /\ view' = IF Current THEN board ELSE IF kept THEN old ELSE {}
    /\ shown' = shown \cup view'
    /\ UNCHANGED <<board, filed, stamp, old, kept, running, pending, refused, used, switches>>
\* The new content is what was read, and the write.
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
\* The change, the import that comes with it and the stamp commit together.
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

\* Going back to 1.13.0, or forward again, also from the middle of a write.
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

\* Whatever either release has shown, the one running shows still.
NothingLost == phase = "idle" => shown \subseteq Served
\* A write refused is never shown, by either release.
NoGhost == shown \cap refused = {}
Opens == (phase = "opening") ~> (phase = "idle")
=============================================================================
