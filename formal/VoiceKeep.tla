---------------------------- MODULE VoiceKeep ----------------------------
EXTENDS Naturals, FiniteSets
\* One Mac, one writer. A note stands for its metadata and distinct sound
\* hash. Notes 1 and 2 have the same request id on different boards.
\* Rows are <<note, day>>. Sound costs one unit (three for note 3),
\* its line one more. Keep three days including today.
CONSTANTS ByRequest, AddToday, TrustBlob, TrustFragment, ScanRows,
          ChargeAgain, ChargeFragment, CheckFirst, IgnoreBare, IgnoreReadError
VARIABLES day, rows, blobs, charged, phase, note, legacy, bare, loose, fragment
vars == <<day,rows,blobs,charged,phase,note,legacy,bare,loose,fragment>>
DayLimit == 6
KeepLimit == 10
Names(s) == {r[1] : r \in s}
Sound(s) == Cardinality(s) + 2 * Cardinality({r \in s : r[1] = 3})
Bytes(s) == Sound(s) + Cardinality(s)
Today(s) == {r \in s : r[2] = day}
Older(s,d) == {r \in s : r[2] >= d /\ r[2] < day}
New == {<<note,day>>}

\* An old day can have a whole line, followed by sound with no line
\* or a line cut after its filename. Only whole entries are imported.
\* Bare files in today's folder survive the sweep of the separate blobs.
Init ==
    /\ day = 1 /\ rows = {}
    /\ legacy \in {"empty","whole","bare","part"}
    /\ phase \in IF legacy = "empty" THEN {"open"} ELSE {"open","unreadable"}
    /\ note = IF phase = "unreadable" THEN 2 ELSE 1
    /\ blobs = CASE legacy = "empty" -> {} [] legacy = "whole" -> {3} [] OTHER -> {1,3}
    /\ bare = IF legacy \in {"bare","part"} THEN {<<1,1>>} ELSE {}
    /\ charged = Sound(bare)
    /\ loose = {} /\ fragment = FALSE

\* Missing notes open as empty. A different read error fails recording 2.
\* The next recording must open the original notes again before its lookup.
ReadError ==
    /\ phase = "unreadable"
    /\ phase' = IF IgnoreReadError THEN "check" ELSE "failed"
    /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,bare,loose,fragment>>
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
    /\ phase = "idle" /\ note' \in 1..3 /\ phase' = "check"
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
    /\ ~Opening /\ phase # "unreadable" /\ phase' = "open"
    /\ (day' = day \/ (phase = "idle" /\ day < 4 /\ day' = day + 1))
    /\ bare' \in CASE day' # day -> {{}}
                   [] phase = "sealed" -> {bare, bare \cup New}
                   [] OTHER -> {bare}
    /\ UNCHANGED <<rows,blobs,charged,note,legacy,loose,fragment>>
Next == ReadError \/ Open \/ Offer \/ Check \/ Seal \/ Commit \/ Restart
Spec == Init /\ [][Next]_vars

Sealed == Names(rows) \subseteq blobs /\ (phase = "sealed" => note \in blobs)
Clean == phase = "idle" => blobs = Names(rows)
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
=============================================================================
