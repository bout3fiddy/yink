---------------------------- MODULE VoiceKeep ----------------------------
EXTENDS Naturals, FiniteSets
\* One Mac, one writer. A note stands for its metadata and distinct sound
\* hash. Notes 1 and 2 have the same request id on different boards.
\* Rows are <<note, day>>. A day holds three units, the Mac five, for
\* three days including today. Note 3 takes two units, the others one.
CONSTANTS ByRequest, AddToday, TrustBlob, TrustFragment, ScanRows,
          ChargeAgain, ChargeFragment, CheckFirst
VARIABLES day, rows, blobs, charged, phase, note, legacy, loose, fragment
vars == <<day,rows,blobs,charged,phase,note,legacy,loose,fragment>>
Names(s) == {r[1] : r \in s}
Bytes(s) == Cardinality(s) + Cardinality({r \in s : r[1] = 3})
Today(s) == {r \in s : r[2] = day}
Older(s,d) == {r \in s : r[2] >= d /\ r[2] < day}
New == {<<note,day>>}

\* An old day can have a whole line, followed by sound with no line
\* or a line cut after its filename. Only whole entries are imported.
Init ==
    /\ day = 1 /\ rows = {} /\ charged = 0 /\ phase = "open" /\ note = 1
    /\ legacy \in {"empty","whole","bare","part"}
    /\ blobs = CASE legacy = "empty" -> {} [] legacy = "whole" -> {3} [] OTHER -> {1,3}
    /\ loose = {} /\ fragment = FALSE
Imported == IF legacy = "empty" THEN rows ELSE rows \cup {<<3,1>>}
Open ==
    LET reserve == 3 + (IF AddToday THEN Bytes(Today(rows)) ELSE 0)
    IN  /\ phase = "open"
        /\ rows' = {r \in Imported : r[2] = day \/
                     (r[2] + 3 > day /\ Bytes(Older(Imported,r[2])) + reserve <= 5)}
        /\ charged' = Bytes(Today(rows'))
        /\ loose' = blobs \ Names(Imported) /\ fragment' = (legacy = "part")
        /\ blobs' = Names(rows') /\ legacy' = "empty" /\ phase' = "idle"
        /\ UNCHANGED <<day,note>>

\* The next lookup sees at most the matching row. Loose sound and a
\* discarded fragment are remembered only to exercise the negative checks.
Offer ==
    /\ phase = "idle" /\ note' \in 1..3 /\ phase' = "check"
    /\ UNCHANGED <<day,rows,blobs,charged,legacy,loose,fragment>>
Lookup == IF ScanRows THEN rows ELSE {r \in rows : r[1] = note}
Check ==
    LET seen == note \in Names(Lookup) \/ (TrustBlob /\ note \in loose)
                \/ (TrustFragment /\ fragment /\ note = 1)
        used == charged + (IF CheckFirst /\ fragment THEN 1 ELSE 0)
    IN  /\ phase = "check"
        /\ phase' = IF seen \/ used + Bytes(New) > 3 THEN "idle" ELSE "temp"
        /\ UNCHANGED <<day,rows,blobs,charged,note,legacy,loose,fragment>>
Seal ==
    /\ phase = "temp" /\ phase' = "sealed"
    /\ blobs' = IF ByRequest /\ note \in {1,2} THEN (blobs \ {3-note}) \cup {note}
                ELSE blobs \cup {note}
    /\ UNCHANGED <<day,rows,charged,note,legacy,loose,fragment>>
Commit ==
    /\ phase = "sealed" /\ phase' = "idle"
    /\ rows' = rows \cup New
    /\ charged' = charged + Bytes(New)
                  + (IF ChargeAgain /\ note \in loose THEN Bytes(New) ELSE 0)
                  + (IF ChargeFragment /\ fragment THEN 1 ELSE 0)
    /\ loose' = loose \ {note} /\ fragment' = FALSE
    /\ UNCHANGED <<day,blobs,note,legacy>>

\* A crash loses temporary work. A sealed file survives until the sweep.
Restart ==
    /\ phase # "open" /\ phase' = "open"
    /\ (day' = day \/ (phase = "idle" /\ day < 4 /\ day' = day + 1))
    /\ UNCHANGED <<rows,blobs,charged,note,legacy,loose,fragment>>
Next == Open \/ Offer \/ Check \/ Seal \/ Commit \/ Restart
Spec == Init /\ [][Next]_vars

Sealed == Names(rows) \subseteq blobs /\ (phase = "sealed" => note \in blobs)
Clean == phase = "idle" => blobs = Names(rows)
Atomic == phase # "open" => charged = Bytes(Today(rows))
Once == Cardinality(Names(rows)) = Cardinality(rows)
Indexed == phase = "check" => Cardinality(Lookup) <= 1
Bounded == phase # "open" =>
    /\ charged <= 3 /\ Bytes(Older(rows,1)) + 3 <= 5
    /\ \A r \in rows : r[2] + 3 > day
Retained == [][phase = "open" =>
    \A r \in Imported \ rows' : r[2] < day /\
        (r[2] + 3 <= day \/ Bytes(Older(Imported,r[2])) > 2)]_vars
Admitted == [][(phase = "check" /\ phase' # "open") =>
    ((phase' = "temp") = (note \notin Names(rows) /\ Bytes(Today(rows)) + Bytes(New) <= 3))]_vars
Saved == [][(phase = "sealed" /\ phase' = "idle") => rows' = rows \cup New]_vars
=============================================================================
