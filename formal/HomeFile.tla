----------------------------- MODULE HomeFile -----------------------------
EXTENDS Naturals
\* One SQLite file for the Mac: paired devices, owed router ports and settings.
\* Two port requests share one router port so replacement can lose or keep an
\* earlier owed forward. Old files are imported once; a damaged file is reported
\* instead of crashing startup or serving empty state.
CONSTANTS CrashOnDamaged, ResetOnDamaged, HalfImportOnError, AskBeforeWrite,
          DropOnWriteFail, DropOnRouteChange, DropOnRefusal, DropOnSilentClose,
          ReimportOnOpen
VARIABLES phase, db, legacy, imported, devices, setting,
          router, rows, owed, asking, held, next_port
vars == <<phase, db, legacy, imported, devices, setting,
          router, rows, owed, asking, held, next_port>>

Init ==
    /\ phase = "closed"
    /\ \/ /\ db = "absent" /\ imported = FALSE
          /\ legacy \in {"empty", "valid", "damaged"}
          /\ devices = 0 /\ setting = "none" /\ rows = {}
          /\ router = IF legacy = "valid" THEN 1 ELSE 0
          /\ next_port = IF legacy = "valid" THEN 2 ELSE 1
       \/ /\ db = "damaged" /\ imported = TRUE /\ legacy = "empty"
          /\ devices = 0 /\ setting = "none" /\ rows = {}
          /\ router = 0 /\ next_port = 1
    /\ owed = {} /\ asking = 0 /\ held = 0

OpenDamaged ==
    /\ phase = "closed" /\ db = "damaged"
    /\ IF CrashOnDamaged THEN
         /\ phase' = "crashed"
         /\ UNCHANGED <<db, legacy, imported, devices, setting,
                        router, rows, owed, asking, held, next_port>>
       ELSE IF ResetOnDamaged THEN
         /\ phase' = "serving" /\ db' = "ok"
         /\ devices' = 0 /\ setting' = "none" /\ rows' = {} /\ owed' = {}
         /\ UNCHANGED <<legacy, imported, router, asking, held, next_port>>
       ELSE
         /\ phase' = "reported"
         /\ UNCHANGED <<db, legacy, imported, devices, setting,
                        router, rows, owed, asking, held, next_port>>

OpenImport ==
    /\ phase = "closed" /\ db = "absent"
    /\ IF legacy = "damaged" THEN
         /\ phase' = IF CrashOnDamaged THEN "crashed" ELSE "reported"
         /\ db' = IF HalfImportOnError THEN "ok" ELSE "absent"
         /\ imported' = HalfImportOnError
         /\ UNCHANGED <<legacy, devices, setting, router, rows, owed, asking, held, next_port>>
       ELSE
         /\ phase' = "serving" /\ db' = "ok" /\ imported' = TRUE
         /\ devices' = IF legacy = "valid" THEN 1 ELSE 0
         /\ setting' = IF legacy = "valid" THEN "old" ELSE "none"
         /\ rows' = IF legacy = "valid" THEN {1} ELSE {}
         /\ owed' = rows'
         /\ UNCHANGED <<legacy, router, asking, held, next_port>>

OpenExisting ==
    /\ phase = "closed" /\ db = "ok"
    /\ phase' = "serving"
    /\ IF ReimportOnOpen /\ legacy # "damaged" THEN
         /\ devices' = IF legacy = "valid" THEN 1 ELSE 0
         /\ setting' = IF legacy = "valid" THEN "old" ELSE "none"
         /\ rows' = IF legacy = "valid" THEN {1} ELSE {}
         /\ owed' = rows'
       ELSE
         /\ owed' = rows
         /\ UNCHANGED <<devices, setting, rows>>
    /\ UNCHANGED <<db, legacy, imported, router, asking, held, next_port>>

\* A port row is written before the router is asked. A failed write leaves every
\* existing owed forward untouched and asks the router for nothing.
BeginOpenWrite ==
    /\ phase = "serving" /\ asking = 0 /\ held = 0 /\ next_port <= 2
    /\ asking' = next_port /\ next_port' = next_port + 1
    /\ rows' = IF AskBeforeWrite THEN rows ELSE rows \cup {next_port}
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting, router, owed, held>>

BeginOpenFail ==
    /\ phase = "serving" /\ asking = 0 /\ held = 0 /\ next_port <= 2
    /\ owed' = IF DropOnWriteFail THEN {} ELSE owed
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting,
                   router, rows, asking, held, next_port>>

\* Route changed or shutdown happened before the router was asked: delete only
\* the new row; any earlier owed forward stays recorded.
AskRouteChanged ==
    /\ phase = "serving" /\ asking # 0
    /\ asking' = 0
    /\ rows' = IF DropOnRouteChange THEN {} ELSE rows \ {asking}
    /\ owed' = IF DropOnRouteChange THEN {} ELSE owed
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting, router, held, next_port>>

\* Router grants the mapping: it now owns the port, superseding earlier owed
\* rows at that port in one atomic commit.
AskGranted ==
    /\ phase = "serving" /\ asking # 0
    /\ router' = asking /\ held' = asking /\ asking' = 0
    /\ rows' = {asking} /\ owed' = {}
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting, next_port>>

\* Router refuses the mapping: delete only the new row; any earlier owed forward
\* may still hold the port and stays recorded.
AskRefused ==
    /\ phase = "serving" /\ asking # 0
    /\ asking' = 0
    /\ rows' = IF DropOnRefusal THEN {} ELSE rows \ {asking}
    /\ owed' = IF DropOnRefusal THEN {} ELSE owed
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting, router, held, next_port>>

\* Router answer lost or shutdown mid-ask: router may have opened the port, so
\* its row stays recorded and owed alongside any earlier owed forward.
AskUnheard ==
    /\ phase = "serving" /\ asking # 0
    /\ router' \in {router, asking}
    /\ owed' = owed \cup {asking} /\ asking' = 0
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting, rows, held, next_port>>

CloseHeld ==
    /\ phase = "serving" /\ held # 0
    /\ held' = 0 /\ owed' = owed \cup {held}
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting,
                   router, rows, asking, next_port>>

\* Owed mappings are released only when no active or asking mapping shares the
\* port, and their row stays until the router confirms removal.
GiveBackConfirmed ==
    /\ phase = "serving" /\ asking = 0 /\ held = 0 /\ owed # {}
    /\ \E p \in owed :
         /\ router' = IF router = p THEN 0 ELSE router
         /\ rows' = rows \ {p} /\ owed' = owed \ {p}
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting, asking, held, next_port>>

GiveBackSilent ==
    /\ phase = "serving" /\ asking = 0 /\ held = 0 /\ owed # {}
    /\ \E p \in owed :
         /\ rows' = IF DropOnSilentClose THEN rows \ {p} ELSE rows
         /\ owed' = IF DropOnSilentClose THEN owed \ {p} ELSE owed
    /\ UNCHANGED <<phase, db, legacy, imported, devices, setting,
                   router, asking, held, next_port>>

PairDevice ==
    /\ phase = "serving" /\ devices < 2
    /\ devices' = devices + 1
    /\ UNCHANGED <<phase, db, legacy, imported, setting,
                   router, rows, owed, asking, held, next_port>>

ForgetDevice ==
    /\ phase = "serving" /\ devices > 0
    /\ devices' = devices - 1
    /\ UNCHANGED <<phase, db, legacy, imported, setting,
                   router, rows, owed, asking, held, next_port>>

WriteSetting ==
    /\ phase = "serving" /\ setting # "new"
    /\ setting' = "new"
    /\ UNCHANGED <<phase, db, legacy, imported, devices,
                   router, rows, owed, asking, held, next_port>>

Restart ==
    /\ phase = "serving"
    /\ phase' = "closed" /\ owed' = {} /\ asking' = 0 /\ held' = 0
    /\ UNCHANGED <<db, legacy, imported, devices, setting, router, rows, next_port>>

RetryReported ==
    /\ phase = "reported"
    /\ phase' = "closed"
    /\ UNCHANGED <<db, legacy, imported, devices, setting,
                   router, rows, owed, asking, held, next_port>>

Corrupt ==
    /\ phase = "closed" /\ db = "ok"
    /\ db' = "damaged"
    /\ UNCHANGED <<phase, legacy, imported, devices, setting,
                   router, rows, owed, asking, held, next_port>>

LegacyChange ==
    /\ phase = "closed" /\ imported
    /\ legacy' \in {"empty", "damaged"} /\ legacy' # legacy
    /\ UNCHANGED <<phase, db, imported, devices, setting,
                   router, rows, owed, asking, held, next_port>>

Next ==
    \/ OpenDamaged \/ OpenImport \/ OpenExisting
    \/ BeginOpenWrite \/ BeginOpenFail
    \/ AskRouteChanged \/ AskGranted \/ AskRefused \/ AskUnheard
    \/ CloseHeld \/ GiveBackConfirmed \/ GiveBackSilent
    \/ PairDevice \/ ForgetDevice \/ WriteSetting
    \/ Restart \/ RetryReported \/ Corrupt \/ LegacyChange

Spec == Init /\ [][Next]_vars

NoStartupCrash == phase # "crashed"
WriteAhead == asking # 0 => asking \in rows
OwedSynced == phase = "serving" /\ db = "ok" =>
    owed \subseteq rows /\ (held # 0 => held \in rows)
RouterTracked == db = "ok" /\ router # 0 =>
    /\ router \in rows
    /\ (phase = "serving" => router \in owed \cup {held, asking})

DamagedRefused ==
    [][(db = "damaged" \/ (db = "absent" /\ legacy = "damaged")) => phase' # "serving"]_vars
AtomicImport ==
    [][(db = "absent" /\ legacy = "damaged") => db' = "absent" /\ ~imported']_vars
ImportOnce ==
    [][(imported /\ phase = "closed" /\ phase' = "serving") =>
         devices' = devices /\ rows' = rows /\ setting' = setting]_vars
=============================================================================
