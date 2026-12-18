---------------------------- MODULE VoiceKeep ----------------------------
EXTENDS Naturals, FiniteSets
\* One Mac, one writer. A note stands for its metadata and distinct sound
\* hash. Notes 1 and 2 have the same request id on different boards.
\* Rows are <<note, day>>. Sound costs one unit (three for note 3),
\* its line one more. Keep three days including today.
CONSTANTS ByRequest, AddToday, TrustBlob, TrustFragment, ScanRows,
          ChargeAgain, ChargeFragment, CheckFirst, IgnoreBare, IgnoreReadError,
          Estimate, PublishEarly, BillReplay, SweepOne, AdoptLoose,
          IgnoreAdded, KeepRemoved, BillAdoptionTwice, DropReplay, OneRetry
VARIABLES day, rows, blobs, charged, phase, note, legacy, bare, loose, fragment
VARIABLES links, pending, paid, paths, lines, again, owed
voice == <<day,rows,blobs,charged,phase,note,legacy,bare,loose,fragment>>
mirror == <<paths,lines>>
board == <<links,pending,paid,mirror>>
vars == <<voice,board,again,owed>>
DayLimit == 6
KeepLimit == 10
Names(s) == {r[1] : r \in s}
Sound(s) == Cardinality(s) + 2 * Cardinality({r \in s : r[1] = 3})
Bytes(s) == Sound(s) + Cardinality(s)
Today(s) == {r \in s : r[2] = day}
Older(s,d) == {r \in s : r[2] >= d /\ r[2] < day}
New == {<<note,day>>}

\* Second view of the same store. One picture and two videos. Boards A
\* and B can both keep video 1, whose WebM bytes also occur as sound 1.
\* The row owns its charge. A board's pictures and videos have separate
\* limits, each two units here. Video 2 fills its budget by itself.
Offers == {<<1,"a">>, <<1,"b">>, <<2,"a">>, <<4,"picture">>}
Accounts == {"a","b","picture"}
Cost(r) == IF r[1] = 2 THEN 2 ELSE 1
Spent(s,k) == Cardinality({r \in s : r[2] = k}) +
              Cardinality({r \in s : r[2] = k /\ r[1] = 2})
Named == Names(rows) \cup Names(links)

\* An old day can have a whole line, followed by sound with no line
\* or a line cut after its filename. Only whole entries are imported.
\* Bare files in today's folder survive the sweep of the separate blobs.
Init ==
    /\ day = 1 /\ rows = {}
    /\ legacy \in {"empty","whole","bare","part"}
    /\ phase \in CASE legacy = "empty" -> {"open"}
                   [] legacy = "whole" -> {"open","unreadable"}
                   [] OTHER -> {"open","unreadable","measuring"}
    /\ note = IF phase \in {"unreadable","measuring"} THEN 2 ELSE 1
    /\ blobs = CASE legacy = "empty" -> {} [] legacy = "whole" -> {3} [] OTHER -> {1,3}
    /\ bare = IF legacy \in {"bare","part"} THEN {<<1,1>>} ELSE {}
    /\ charged = Sound(bare)
    /\ loose = {} /\ fragment = FALSE
    /\ links = {} /\ pending = <<>> /\ paid = [k \in Accounts |-> 0]
    /\ paths = {} /\ lines = {}
    \* The same recording can be sent again, twice, while that write is in flight.
    \* The keeper owes each a try; with OneRetry it remembers only that one came.
    /\ again \in IF phase \in {"unreadable","measuring"} THEN 0..2 ELSE {0}
    /\ owed = IF OneRetry /\ again > 1 THEN 1 ELSE again

\* Missing notes open as empty. A different read error fails recording 2.
\* The next recording must open the original notes again before its lookup.
ReadError ==
    /\ phase = "unreadable"
    /\ phase' = IF IgnoreReadError THEN "check" ELSE "failed"
    /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,bare,loose,fragment>>
\* A complete inventory is required for admission. A failed measurement
\* ends this offer. The next one must start over with the same files.
MeasureError ==
    /\ phase = "measuring"
    /\ phase' = IF Estimate THEN "check" ELSE "failed"
    /\ charged' = IF Estimate THEN 0 ELSE charged
    /\ UNCHANGED <<day,rows,blobs,note,legacy,bare,loose,fragment>>
Opening == phase \in {"open","failed"}
Imported == IF legacy = "empty" THEN rows ELSE rows \cup {<<3,1>>}
Open ==
    LET reserve == DayLimit + (IF AddToday THEN Bytes(Today(rows)) ELSE 0)
    IN  /\ Opening
        /\ rows' = {r \in Imported : r[2] = day \/
                     (r[2] + 3 > day /\ Bytes(Older(Imported,r[2])) + reserve <= KeepLimit)}
        /\ charged' = Bytes(Today(rows')) + Sound(bare)
        /\ loose' = blobs \ Names(Imported) /\ fragment' = (legacy = "part")
        /\ blobs' = Names(rows') /\ legacy' = "empty" /\ phase' = "idle"
        /\ UNCHANGED <<day,note,bare>>

\* The next lookup sees at most the matching row. Loose sound and a
\* discarded fragment are remembered only to exercise the negative checks.
Offer ==
    /\ phase = "idle" /\ note' \in IF owed > 0 /\ ~DropReplay THEN {note} ELSE 1..3
    \* A try owed may fail as the first did.
    /\ phase' \in IF owed > 0 THEN {"check","unreadable"} ELSE {"check"}
    /\ UNCHANGED <<day,rows,blobs,charged,legacy,bare,loose,fragment>>
Lookup == IF ScanRows THEN rows ELSE {r \in rows : r[1] = note}
\* Only the file this offer would replace has already paid for its sound.
Replaced == Sound(bare \cap New)
Check ==
    LET seen == note \in Names(Lookup) \/ (TrustBlob /\ note \in loose)
                \/ (TrustFragment /\ fragment /\ note = 1)
        used == charged - (IF IgnoreBare THEN Sound(bare) ELSE Replaced)
                + (IF CheckFirst /\ fragment THEN 1 ELSE 0)
    IN  /\ phase = "check"
        /\ phase' = IF seen \/ used + Bytes(New) > DayLimit THEN "idle" ELSE "temp"
        /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,bare,loose,fragment>>
Seal ==
    /\ phase = "temp" /\ phase' = "sealed"
    /\ blobs' = IF ByRequest /\ note \in {1,2} THEN (blobs \ {3-note}) \cup {note}
                ELSE blobs \cup {note}
    /\ UNCHANGED <<day,rows,charged,note,legacy,bare,loose,fragment>>
Commit ==
    /\ phase = "sealed" /\ phase' = "idle"
    /\ rows' = rows \cup New
    /\ charged' = charged - Replaced + Bytes(New)
                  + (IF ChargeAgain /\ note \in loose THEN Bytes(New) ELSE 0)
                  + (IF ChargeFragment /\ fragment THEN 1 ELSE 0)
    /\ bare' = bare \ New /\ loose' = loose \ {note} /\ fragment' = FALSE
    /\ UNCHANGED <<day,blobs,note,legacy>>

\* A crash loses temporary work. It can land before or after linking the
\* sealed sound into today's folder. Only today's bare files are modelled.
Restart ==
    /\ phase \in {"idle","check","temp","sealed"} /\ phase' = "open"
    /\ (day' = day \/ (phase = "idle" /\ day < 4 /\ day' = day + 1))
    /\ bare' \in CASE day' # day -> {{}}
                   [] phase = "sealed" -> {bare, bare \cup New}
                   [] OTHER -> {bare}
    /\ UNCHANGED <<rows,blobs,charged,note,legacy,loose,fragment>>

\* Explore the board lifecycle with and without a retained recording.
\* Branch at rest instead of multiplying the daily histories by every
\* upload history. Media.tla decides when a board may release a row.
Boards ==
    /\ phase = "idle" /\ day = 1 /\ rows \subseteq {<<1,1>>}
    /\ bare = {} /\ loose = {} /\ ~fragment /\ note = 1
    /\ phase' = "ready" /\ lines' = rows
    /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,bare,loose,fragment,links,pending,paid,paths>>
Start ==
    /\ phase = "ready" /\ pending' \in Offers /\ phase' = "writing"
    /\ UNCHANGED <<blobs,links,paid,mirror>>
Finish ==
    /\ phase = "writing" /\ phase' = "whole"
    /\ UNCHANGED <<blobs,board>>
Publish ==
    /\ phase = "whole" /\ phase' = "published"
    /\ blobs' = blobs \cup {pending[1]}
    /\ UNCHANGED board
Link ==
    LET k == pending[2]
        extra == IF pending \in links /\ ~BillReplay THEN 0 ELSE Cost(pending)
    IN  /\ phase = "published" \/ (PublishEarly /\ phase = "writing")
        /\ IF paid[k] + extra <= 2
           THEN /\ links' = links \cup {pending}
                /\ paths' = paths \cup {pending}
                /\ paid' = [paid EXCEPT ![k] = @ + extra]
           ELSE UNCHANGED <<links,paid,paths>>
        /\ phase' = "ready" /\ pending' = <<>>
        /\ blobs' = blobs \cap Named' /\ UNCHANGED lines
Release ==
    /\ phase = "ready" /\ \E r \in links :
        /\ links' = links \ {r}
        /\ paths' = paths \ {r}
        /\ paid' = [paid EXCEPT ![r[2]] = @ - Cost(r)]
        /\ blobs' = IF SweepOne THEN blobs \ {r[1]} ELSE Named'
    /\ UNCHANGED <<phase,pending,lines>>
Interrupt ==
    /\ phase \in {"writing","whole","published"} /\ phase' = "recover"
    /\ UNCHANGED <<blobs,board>>
Expire ==
    /\ phase = "ready" /\ rows # {} /\ day' = 4
    /\ rows' = {} /\ lines' = {} /\ charged' = 0 /\ blobs' = Names(links)
    /\ UNCHANGED <<phase,note,legacy,bare,loose,fragment,links,pending,paid,paths>>

\* Only one release runs. 1.13.0 owns whole files renamed to a board's
\* final paths and whole lines with their sounds. An interrupted upload
\* (part, loose blob or uncommitted hard link) is not such an owner.
\* The index, its charges and sealed store stand still while it runs.
Old == phase \in {"old","pruned"}
Downgrade ==
    /\ phase \in {"ready","recover"} /\ phase' = "old"
    /\ UNCHANGED mirror
OldKeep ==
    /\ phase = "old" /\ \E r \in Offers \ paths :
        /\ Spent(paths \cup {r},r[2]) <= 2 /\ paths' = paths \cup {r}
    /\ UNCHANGED <<phase,lines>>
OldRemove ==
    /\ phase = "old" /\ \E r \in paths : paths' = paths \ {r}
    /\ UNCHANGED <<phase,lines>>
OldAppend ==
    /\ phase = "old" /\ day = 1
    /\ \E r \in {<<1,1>>,<<2,1>>} \ lines : lines' = lines \cup {r}
    /\ UNCHANGED <<phase,paths>>
OldPrune ==
    /\ phase = "old" /\ lines # {} /\ phase' = "pruned"
    /\ lines' = {} /\ UNCHANGED paths

\* Reopen from the old owners, even after an earlier import. A pending
\* name gains a row only if 1.13.0 itself finished a file at that path.
Reconcile ==
    LET owned == (links \cap paths) \cup (IF IgnoreAdded THEN {} ELSE paths \ links)
                                    \cup (IF KeepRemoved THEN links \ paths ELSE {})
        stray == IF pending = <<>> THEN {} ELSE
                    IF Spent(owned,pending[2]) = 0 THEN {pending} ELSE {}
    IN  /\ phase' = "ready" /\ pending' = <<>>
        /\ links' = IF AdoptLoose THEN owned \cup stray ELSE owned
        /\ rows' = IF IgnoreAdded THEN rows \cap lines ELSE lines
        /\ day' = IF phase = "pruned" THEN 4 ELSE day
        /\ charged' = Bytes({r \in rows' : r[2] = day'})
        /\ paid' = [k \in Accounts |-> Spent(links',k) +
                       (IF BillAdoptionTwice THEN Spent(links' \ links,k) ELSE 0)]
        /\ blobs' = Named' /\ UNCHANGED mirror
Recover == phase = "recover" /\ Reconcile
Upgrade == Old /\ Reconcile
\* A recording sent again while its write is in flight is passed by. Should
\* that write fail, it is offered again, once for each send; a restart forgets it.
Left(n) == IF phase' = "open" \/ (phase' = "idle" /\ phase \notin {"failed","idle"}) THEN 0
           ELSE IF phase = "idle" /\ n > 0 THEN n - 1 ELSE n
Next ==
    \/ /\ ReadError \/ MeasureError \/ Open \/ Offer \/ Check \/ Seal \/ Commit \/ Restart
       /\ UNCHANGED board /\ again' = Left(again) /\ owed' = Left(owed)
    \/ /\ Boards \/ Expire
       /\ UNCHANGED <<again,owed>>
    \/ /\ UNCHANGED <<day,rows,charged,note,legacy,bare,loose,fragment,again,owed>>
       /\ Start \/ Finish \/ Publish \/ Link \/ Release \/ Interrupt
    \/ /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,bare,loose,fragment,links,pending,paid>>
       /\ UNCHANGED <<again,owed>>
       /\ Downgrade \/ OldKeep \/ OldRemove \/ OldAppend \/ OldPrune
    \/ /\ UNCHANGED <<note,legacy,bare,loose,fragment,again,owed>>
       /\ Recover \/ Upgrade
Spec == Init /\ [][Next]_vars

Sealed == Named \subseteq blobs /\ (phase = "sealed" => note \in blobs)
          /\ (phase = "published" => pending[1] \in blobs)
Clean == phase \in {"idle","ready"} => blobs = Named
Atomic == phase # "open" =>
    /\ charged = Bytes(Today(rows)) + Sound(bare)
    /\ bare \cap rows = {} /\ bare = Today(bare)
Once == Cardinality(Names(rows)) = Cardinality(rows)
Indexed == phase = "check" => Cardinality(Lookup) <= 1
Bounded == phase # "open" =>
    /\ charged <= DayLimit /\ Bytes(Older(rows,1)) + DayLimit <= KeepLimit
    /\ \A r \in rows : r[2] + 3 > day
ReadSafe == [][phase = "unreadable" =>
    (phase' = "failed" /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,bare,loose,fragment>>)]_vars
Reopened == [][(Opening /\ legacy # "empty") =>
    (phase' = "idle" /\ rows' = Imported /\ UNCHANGED bare)]_vars
Retained == [][Opening =>
    \A r \in Imported \ rows' : r[2] < day /\
        (r[2] + 3 <= day \/ Bytes(Older(Imported,r[2])) + DayLimit > KeepLimit)]_vars
Admitted == [][(phase = "check" /\ phase' # "open") =>
    ((phase' = "temp") = (note \notin Names(rows) /\
        Bytes(Today(rows) \cup New) + Sound(bare \ New) <= DayLimit))]_vars
Saved == [][(phase = "sealed" /\ phase' = "idle") => rows' = rows \cup New]_vars
Retried == [][(again > 0 /\ phase = "idle" /\ phase' \in {"check","unreadable"})
               => note' = note]_vars
Measured == [][phase = "measuring" =>
    (phase' = "failed" /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,bare,loose,fragment>>)]_vars
Exact == \A k \in Accounts : paid[k] = Spent(links,k) /\ paid[k] <= 2
Visible == [][(phase = "published" /\ phase' = "ready") =>
    links' = IF Spent(links \cup {pending},pending[2]) <= 2 THEN links \cup {pending} ELSE links]_vars
Unlinked == [][/\ phase \in {"writing","whole","recover"} => UNCHANGED <<links,paths>>
               /\ Old /\ ~Old' => (links' \ links) \subseteq paths]_vars
\* Equality checks both directions, by owner even when the bytes are shared.
Served == IF Old THEN mirror ELSE <<links,rows>>
RoundTrip == [][(Old # Old') => UNCHANGED Served]_vars
=============================================================================
