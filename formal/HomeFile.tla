----------------------------- MODULE HomeFile -----------------------------
EXTENDS Naturals
\* One SQLite file for the Mac: paired devices, owed router ports and settings,
\* mirrored to release 1.13.0's old files right after each commit until accept.
\* One release runs at a time, and either may follow the other. Each old file's
\* stamp is kept in the database; on open, old files are read again only when a
\* stamp differs, in which case the old files win. Two port requests share one
\* router port so replacement can lose or keep an earlier owed forward. Damaged
\* storage is reported instead of crashing startup or serving empty state.
CONSTANTS MaxSwitches,
          CrashOnDamaged, ResetOnDamaged, HalfImportOnError, AskBeforeWrite,
          DropOnWriteFail, DropOnRouteChange, DropOnRefusal, DropOnSilentClose,
          ReimportOnOpen, SkipMirror, MirrorBeforeCommit, IgnoreStamp
VARIABLES running, phase, switches, db, imported, old_read,
          devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
          old_valid, old_devices, old_setting, old_rows,
          w_op, w_stage, confirmed_devs, forgotten, refused_devs, confirmed_set,
          router, owed, asking, held, next_port, next_dev, next_set
vars == <<running, phase, switches, db, imported, old_read,
          devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
          old_valid, old_devices, old_setting, old_rows,
          w_op, w_stage, confirmed_devs, forgotten, refused_devs, confirmed_set,
          router, owed, asking, held, next_port, next_dev, next_set>>

ServedDevices == IF running = "new" THEN devices ELSE old_devices
ServedSetting == IF running = "new" THEN setting ELSE old_setting
ServedRows == IF running = "new" THEN rows ELSE old_rows

DevStampMatches == old_valid /\ stamp_dev = old_devices
SetStampMatches == stamp_set = old_setting
RowStampMatches == stamp_rows = old_rows
AllStampsMatch == DevStampMatches /\ SetStampMatches /\ RowStampMatches

Init ==
    /\ running = "new" /\ phase = "closed" /\ switches = 0 /\ old_read = FALSE
    /\ w_op = "none" /\ w_stage = "none"
    /\ forgotten = {} /\ refused_devs = {}
    /\ owed = {} /\ asking = 0 /\ held = 0
    /\ \/ /\ db = "absent" /\ imported = FALSE
          /\ devices = {} /\ setting = 0 /\ rows = {}
          /\ stamp_dev = {} /\ stamp_set = 0 /\ stamp_rows = {}
          /\ \/ /\ old_valid = TRUE /\ old_devices = {} /\ old_setting = 0 /\ old_rows = {}
                /\ confirmed_devs = {} /\ confirmed_set = 0
                /\ router = 0 /\ next_port = 1 /\ next_dev = 1 /\ next_set = 1
             \/ /\ old_valid = TRUE /\ old_devices = {1} /\ old_setting = 1 /\ old_rows = {1}
                /\ confirmed_devs = {1} /\ confirmed_set = 1
                /\ router = 1 /\ next_port = 2 /\ next_dev = 2 /\ next_set = 2
             \/ /\ old_valid = FALSE /\ old_devices = {} /\ old_setting = 0 /\ old_rows = {}
                /\ confirmed_devs = {} /\ confirmed_set = 0
                /\ router = 0 /\ next_port = 1 /\ next_dev = 1 /\ next_set = 1
       \/ /\ db = "damaged" /\ imported = TRUE
          /\ devices = {} /\ setting = 0 /\ rows = {}
          /\ stamp_dev = {} /\ stamp_set = 0 /\ stamp_rows = {}
          /\ old_valid = TRUE /\ old_devices = {} /\ old_setting = 0 /\ old_rows = {}
          /\ confirmed_devs = {} /\ confirmed_set = 0
          /\ router = 0 /\ next_port = 1 /\ next_dev = 1 /\ next_set = 1

OpenDamaged ==
    /\ running = "new" /\ phase = "closed" /\ db = "damaged"
    /\ IF CrashOnDamaged THEN
         /\ phase' = "crashed"
         /\ UNCHANGED <<running, switches, db, imported, old_read,
                        devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                        old_valid, old_devices, old_setting, old_rows,
                        w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                        confirmed_set, router, owed, asking, held,
                        next_port, next_dev, next_set>>
       ELSE IF ResetOnDamaged THEN
         /\ phase' = "serving" /\ db' = "ok" /\ old_read' = FALSE
         /\ devices' = {} /\ setting' = 0 /\ rows' = {} /\ owed' = {}
         /\ stamp_dev' = {} /\ stamp_set' = 0 /\ stamp_rows' = {}
         /\ UNCHANGED <<running, switches, imported,
                        old_valid, old_devices, old_setting, old_rows,
                        w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                        confirmed_set, router, asking, held,
                        next_port, next_dev, next_set>>
       ELSE
         /\ phase' = "reported"
         /\ UNCHANGED <<running, switches, db, imported, old_read,
                        devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                        old_valid, old_devices, old_setting, old_rows,
                        w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                        confirmed_set, router, owed, asking, held,
                        next_port, next_dev, next_set>>

OpenImport ==
    /\ running = "new" /\ phase = "closed" /\ db = "absent"
    /\ IF ~old_valid THEN
         /\ phase' = IF CrashOnDamaged THEN "crashed" ELSE "reported"
         /\ db' = IF HalfImportOnError THEN "ok" ELSE "absent"
         /\ imported' = HalfImportOnError
         /\ UNCHANGED <<running, switches, old_read,
                        devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                        old_valid, old_devices, old_setting, old_rows,
                        w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                        confirmed_set, router, owed, asking, held,
                        next_port, next_dev, next_set>>
       ELSE
         /\ phase' = "serving" /\ db' = "ok" /\ imported' = TRUE /\ old_read' = TRUE
         /\ devices' = old_devices /\ stamp_dev' = old_devices
         /\ setting' = old_setting /\ stamp_set' = old_setting
         /\ rows' = old_rows /\ stamp_rows' = old_rows
         /\ owed' = old_rows
         /\ UNCHANGED <<running, switches, old_valid, old_devices, old_setting, old_rows,
                        w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                        confirmed_set, router, asking, held,
                        next_port, next_dev, next_set>>

\* On open, old files are read again only when a stamp differs; then the old files win.
OpenExisting ==
    /\ running = "new" /\ phase = "closed" /\ db = "ok"
    /\ LET re_dev == (~DevStampMatches /\ ~IgnoreStamp) \/ ReimportOnOpen
           re_set == (~SetStampMatches /\ ~IgnoreStamp) \/ ReimportOnOpen
           re_rows == (~RowStampMatches /\ ~IgnoreStamp) \/ ReimportOnOpen
       IN IF re_dev /\ ~old_valid THEN
            /\ phase' = IF CrashOnDamaged THEN "crashed" ELSE "reported"
            /\ UNCHANGED <<running, switches, db, imported, old_read,
                           devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                           old_valid, old_devices, old_setting, old_rows,
                           w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                           confirmed_set, router, owed, asking, held,
                           next_port, next_dev, next_set>>
          ELSE
            /\ phase' = "serving"
            /\ old_read' = (re_dev \/ re_set \/ re_rows)
            /\ devices' = IF re_dev THEN old_devices ELSE devices
            /\ stamp_dev' = IF re_dev THEN old_devices ELSE stamp_dev
            /\ setting' = IF re_set THEN old_setting ELSE setting
            /\ stamp_set' = IF re_set THEN old_setting ELSE stamp_set
            /\ rows' = IF re_rows THEN old_rows ELSE rows
            /\ stamp_rows' = IF re_rows THEN old_rows ELSE stamp_rows
            /\ owed' = rows'
            /\ UNCHANGED <<running, switches, db, imported,
                           old_valid, old_devices, old_setting, old_rows,
                           w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                           confirmed_set, router, asking, held,
                           next_port, next_dev, next_set>>

\* ---- New build writes: commit with new stamp first, mirror right after, then confirm ----

CommitPair ==
    /\ ~MirrorBeforeCommit /\ running = "new" /\ phase = "serving"
    /\ w_op = "none" /\ next_dev <= 2
    /\ devices' = devices \cup {next_dev}
    /\ stamp_dev' = IF SkipMirror THEN stamp_dev ELSE devices'
    /\ w_op' = "pair" /\ w_stage' = "committed" /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   setting, rows, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   confirmed_devs, forgotten, refused_devs, confirmed_set,
                   router, owed, asking, held, next_port, next_dev, next_set>>

CommitForget ==
    /\ ~MirrorBeforeCommit /\ running = "new" /\ phase = "serving"
    /\ w_op = "none" /\ devices # {}
    /\ \E d \in devices :
         /\ devices' = devices \ {d}
         /\ stamp_dev' = IF SkipMirror THEN stamp_dev ELSE devices'
         /\ w_op' = IF d = 1 THEN "forget1" ELSE "forget2"
         /\ w_stage' = "committed" /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   setting, rows, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   confirmed_devs, forgotten, refused_devs, confirmed_set,
                   router, owed, asking, held, next_port, next_dev, next_set>>

CommitSetting ==
    /\ ~MirrorBeforeCommit /\ running = "new" /\ phase = "serving"
    /\ w_op = "none" /\ next_set <= 2
    /\ setting' = next_set
    /\ stamp_set' = IF SkipMirror THEN stamp_set ELSE next_set
    /\ w_op' = "set" /\ w_stage' = "committed" /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, rows, stamp_dev, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   confirmed_devs, forgotten, refused_devs, confirmed_set,
                   router, owed, asking, held, next_port, next_dev, next_set>>

MirrorAndConfirm ==
    /\ running = "new" /\ phase = "serving" /\ w_stage = "committed"
    /\ old_devices' = IF SkipMirror \/ w_op = "set" THEN old_devices ELSE devices
    /\ old_setting' = IF SkipMirror \/ w_op # "set" THEN old_setting ELSE setting
    /\ confirmed_devs' =
         IF w_op = "pair" THEN confirmed_devs \cup {next_dev}
         ELSE IF w_op = "forget1" THEN confirmed_devs \ {1}
         ELSE IF w_op = "forget2" THEN confirmed_devs \ {2}
         ELSE confirmed_devs
    /\ forgotten' =
         IF w_op = "forget1" THEN forgotten \cup {1}
         ELSE IF w_op = "forget2" THEN forgotten \cup {2}
         ELSE forgotten
    /\ confirmed_set' = IF w_op = "set" THEN setting ELSE confirmed_set
    /\ next_dev' = IF w_op = "pair" THEN next_dev + 1 ELSE next_dev
    /\ next_set' = IF w_op = "set" THEN next_set + 1 ELSE next_set
    /\ w_op' = "none" /\ w_stage' = "none"
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_rows, refused_devs,
                   router, owed, asking, held, next_port>>

\* Crash after commit and before mirror: stamp differs from old file, so old files win.
CrashBeforeMirror ==
    /\ running = "new" /\ phase = "serving" /\ w_stage = "committed"
    /\ phase' = "closed" /\ owed' = {} /\ asking' = 0 /\ held' = 0
    /\ w_op' = "none" /\ w_stage' = "none" /\ old_read' = FALSE
    /\ UNCHANGED <<running, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   confirmed_devs, forgotten, refused_devs, confirmed_set,
                   router, next_port, next_dev, next_set>>

\* Crash after both commit and mirror, just before returning to the caller.
MirrorThenCrash ==
    /\ running = "new" /\ phase = "serving" /\ w_stage = "committed" /\ ~SkipMirror
    /\ old_devices' = IF w_op = "set" THEN old_devices ELSE devices
    /\ old_setting' = IF w_op # "set" THEN old_setting ELSE setting
    /\ confirmed_devs' =
         IF w_op = "pair" THEN confirmed_devs \cup {next_dev}
         ELSE IF w_op = "forget1" THEN confirmed_devs \ {1}
         ELSE IF w_op = "forget2" THEN confirmed_devs \ {2}
         ELSE confirmed_devs
    /\ forgotten' =
         IF w_op = "forget1" THEN forgotten \cup {1}
         ELSE IF w_op = "forget2" THEN forgotten \cup {2}
         ELSE forgotten
    /\ confirmed_set' = IF w_op = "set" THEN setting ELSE confirmed_set
    /\ next_dev' = IF w_op = "pair" THEN next_dev + 1 ELSE next_dev
    /\ next_set' = IF w_op = "set" THEN next_set + 1 ELSE next_set
    /\ phase' = "closed" /\ owed' = {} /\ asking' = 0 /\ held' = 0
    /\ w_op' = "none" /\ w_stage' = "none" /\ old_read' = FALSE
    /\ UNCHANGED <<running, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_rows, refused_devs, router, next_port>>

\* Live mirror I/O error: revert SQLite state and stamp back to the untouched old file.
MirrorFailRollback ==
    /\ running = "new" /\ phase = "serving" /\ w_stage = "committed" /\ ~SkipMirror
    /\ devices' = old_devices /\ stamp_dev' = old_devices
    /\ setting' = old_setting /\ stamp_set' = old_setting
    /\ w_op' = "none" /\ w_stage' = "none"
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   rows, stamp_rows, old_valid, old_devices, old_setting, old_rows,
                   confirmed_devs, forgotten, refused_devs, confirmed_set,
                   router, owed, asking, held, next_port, next_dev, next_set>>

\* Broken variant only: mirroring an old file before committing to SQLite.
StartMirrorEarly ==
    /\ MirrorBeforeCommit /\ running = "new" /\ phase = "serving" /\ w_op = "none"
    /\ \/ /\ next_dev <= 2
          /\ old_devices' = devices \cup {next_dev}
          /\ w_op' = "pair" /\ w_stage' = "mirrored" /\ old_read' = FALSE
          /\ UNCHANGED <<old_setting>>
       \/ /\ devices # {}
          /\ \E d \in devices :
               /\ old_devices' = devices \ {d}
               /\ w_op' = IF d = 1 THEN "forget1" ELSE "forget2"
               /\ w_stage' = "mirrored" /\ old_read' = FALSE
               /\ UNCHANGED <<old_setting>>
       \/ /\ next_set <= 2
          /\ old_setting' = next_set
          /\ w_op' = "set" /\ w_stage' = "mirrored" /\ old_read' = FALSE
          /\ UNCHANGED <<old_devices>>
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_rows, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, owed, asking, held,
                   next_port, next_dev, next_set>>

CommitAfterMirror ==
    /\ running = "new" /\ phase = "serving" /\ w_stage = "mirrored"
    /\ devices' = IF w_op = "set" THEN devices ELSE old_devices
    /\ stamp_dev' = IF w_op = "set" THEN stamp_dev ELSE old_devices
    /\ setting' = IF w_op = "set" THEN old_setting ELSE setting
    /\ stamp_set' = IF w_op = "set" THEN old_setting ELSE stamp_set
    /\ confirmed_devs' =
         IF w_op = "pair" THEN confirmed_devs \cup {next_dev}
         ELSE IF w_op = "forget1" THEN confirmed_devs \ {1}
         ELSE IF w_op = "forget2" THEN confirmed_devs \ {2}
         ELSE confirmed_devs
    /\ forgotten' =
         IF w_op = "forget1" THEN forgotten \cup {1}
         ELSE IF w_op = "forget2" THEN forgotten \cup {2}
         ELSE forgotten
    /\ confirmed_set' = IF w_op = "set" THEN old_setting ELSE confirmed_set
    /\ next_dev' = IF w_op = "pair" THEN next_dev + 1 ELSE next_dev
    /\ next_set' = IF w_op = "set" THEN next_set + 1 ELSE next_set
    /\ w_op' = "none" /\ w_stage' = "none"
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   rows, stamp_rows, old_valid, old_devices, old_setting, old_rows,
                   refused_devs, router, owed, asking, held, next_port>>

CommitFailAfterMirror ==
    /\ running = "new" /\ phase = "serving" /\ w_stage = "mirrored"
    /\ refused_devs' = IF w_op = "pair" THEN refused_devs \cup {next_dev} ELSE refused_devs
    /\ next_dev' = IF w_op = "pair" THEN next_dev + 1 ELSE next_dev
    /\ w_op' = "none" /\ w_stage' = "none"
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   confirmed_devs, forgotten, confirmed_set,
                   router, owed, asking, held, next_port, next_set>>

\* ---- Router port forwards (new build): write-ahead row committed & mirrored ----

BeginOpenWrite ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none"
    /\ asking = 0 /\ held = 0 /\ next_port <= 2
    /\ asking' = next_port /\ next_port' = next_port + 1 /\ old_read' = FALSE
    /\ rows' = IF AskBeforeWrite THEN rows ELSE rows \cup {next_port}
    /\ stamp_rows' = IF AskBeforeWrite \/ SkipMirror THEN stamp_rows ELSE rows'
    /\ old_rows' = IF AskBeforeWrite \/ SkipMirror THEN old_rows ELSE rows'
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, stamp_dev, stamp_set,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, owed, held, next_dev, next_set>>

BeginOpenFail ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none"
    /\ asking = 0 /\ held = 0 /\ next_port <= 2
    /\ owed' = IF DropOnWriteFail THEN {} ELSE owed
    /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, asking, held,
                   next_port, next_dev, next_set>>

AskRouteChanged ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none" /\ asking # 0
    /\ asking' = 0 /\ old_read' = FALSE
    /\ rows' = IF DropOnRouteChange THEN {} ELSE rows \ {asking}
    /\ stamp_rows' = IF SkipMirror THEN stamp_rows ELSE rows'
    /\ old_rows' = IF SkipMirror THEN old_rows ELSE rows'
    /\ owed' = IF DropOnRouteChange THEN {} ELSE owed
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, stamp_dev, stamp_set,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, held, next_port, next_dev, next_set>>

AskGranted ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none" /\ asking # 0
    /\ router' = asking /\ held' = asking /\ asking' = 0 /\ old_read' = FALSE
    /\ rows' = {asking} /\ owed' = {}
    /\ stamp_rows' = IF SkipMirror THEN stamp_rows ELSE {asking}
    /\ old_rows' = IF SkipMirror THEN old_rows ELSE {asking}
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, stamp_dev, stamp_set,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, next_port, next_dev, next_set>>

AskRefused ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none" /\ asking # 0
    /\ asking' = 0 /\ old_read' = FALSE
    /\ rows' = IF DropOnRefusal THEN {} ELSE rows \ {asking}
    /\ stamp_rows' = IF SkipMirror THEN stamp_rows ELSE rows'
    /\ old_rows' = IF SkipMirror THEN old_rows ELSE rows'
    /\ owed' = IF DropOnRefusal THEN {} ELSE owed
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, stamp_dev, stamp_set,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, held, next_port, next_dev, next_set>>

AskUnheard ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none" /\ asking # 0
    /\ router' \in {router, asking}
    /\ owed' = owed \cup {asking} /\ asking' = 0 /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, held, next_port, next_dev, next_set>>

CloseHeld ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none" /\ held # 0
    /\ held' = 0 /\ owed' = owed \cup {held} /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, asking, next_port, next_dev, next_set>>

GiveBackConfirmed ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none"
    /\ asking = 0 /\ held = 0 /\ owed # {}
    /\ \E p \in owed :
         /\ router' = IF router = p THEN 0 ELSE router
         /\ rows' = rows \ {p} /\ owed' = owed \ {p}
         /\ stamp_rows' = IF SkipMirror THEN stamp_rows ELSE rows'
         /\ old_rows' = IF SkipMirror THEN old_rows ELSE rows'
    /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, stamp_dev, stamp_set,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, asking, held, next_port, next_dev, next_set>>

GiveBackSilent ==
    /\ running = "new" /\ phase = "serving" /\ w_op = "none"
    /\ asking = 0 /\ held = 0 /\ owed # {}
    /\ \E p \in owed :
         /\ rows' = IF DropOnSilentClose THEN rows \ {p} ELSE rows
         /\ stamp_rows' = IF DropOnSilentClose /\ ~SkipMirror THEN rows' ELSE stamp_rows
         /\ old_rows' = IF DropOnSilentClose /\ ~SkipMirror THEN rows' ELSE old_rows
         /\ owed' = IF DropOnSilentClose THEN owed \ {p} ELSE owed
    /\ old_read' = FALSE
    /\ UNCHANGED <<running, phase, switches, db, imported,
                   devices, setting, stamp_dev, stamp_set,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, asking, held, next_port, next_dev, next_set>>

\* ---- Release 1.13.0: reads and writes the old files alone ----

OldOpen ==
    /\ running = "old" /\ phase = "closed"
    /\ IF ~old_valid THEN
         /\ phase' = IF CrashOnDamaged THEN "crashed" ELSE "reported"
         /\ UNCHANGED <<running, switches, db, imported, old_read,
                        devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                        old_valid, old_devices, old_setting, old_rows,
                        w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                        confirmed_set, router, owed, asking, held,
                        next_port, next_dev, next_set>>
       ELSE
         /\ phase' = "serving" /\ owed' = old_rows
         /\ UNCHANGED <<running, switches, db, imported, old_read,
                        devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                        old_valid, old_devices, old_setting, old_rows,
                        w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                        confirmed_set, router, asking, held,
                        next_port, next_dev, next_set>>

OldPairDevice ==
    /\ running = "old" /\ phase = "serving" /\ next_dev <= 2
    /\ old_devices' = old_devices \cup {next_dev}
    /\ confirmed_devs' = confirmed_devs \cup {next_dev}
    /\ next_dev' = next_dev + 1
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_setting, old_rows,
                   w_op, w_stage, forgotten, refused_devs, confirmed_set,
                   router, owed, asking, held, next_port, next_set>>

OldForgetDevice ==
    /\ running = "old" /\ phase = "serving" /\ old_devices # {}
    /\ \E d \in old_devices :
         /\ old_devices' = old_devices \ {d}
         /\ confirmed_devs' = confirmed_devs \ {d}
         /\ forgotten' = forgotten \cup {d}
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_setting, old_rows,
                   w_op, w_stage, refused_devs, confirmed_set,
                   router, owed, asking, held, next_port, next_dev, next_set>>

OldWriteSetting ==
    /\ running = "old" /\ phase = "serving" /\ next_set <= 2
    /\ old_setting' = next_set /\ confirmed_set' = next_set /\ next_set' = next_set + 1
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   router, owed, asking, held, next_port, next_dev>>

OldOpenPort ==
    /\ running = "old" /\ phase = "serving" /\ router = 0 /\ next_port <= 2
    /\ router' = next_port /\ old_rows' = old_rows \cup {next_port}
    /\ owed' = owed \cup {next_port} /\ next_port' = next_port + 1
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, asking, held, next_dev, next_set>>

OldGiveBackConfirmed ==
    /\ running = "old" /\ phase = "serving" /\ owed # {}
    /\ \E p \in owed :
         /\ router' = IF router = p THEN 0 ELSE router
         /\ old_rows' = old_rows \ {p} /\ owed' = owed \ {p}
    /\ UNCHANGED <<running, phase, switches, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, asking, held, next_port, next_dev, next_set>>

\* ---- Lifecycle, corruption, downgrade and re-upgrade ----

Restart ==
    /\ phase = "serving" /\ w_op = "none"
    /\ phase' = "closed" /\ owed' = {} /\ asking' = 0 /\ held' = 0 /\ old_read' = FALSE
    /\ UNCHANGED <<running, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, next_port, next_dev, next_set>>

RetryReported ==
    /\ phase = "reported"
    /\ phase' = "closed" /\ old_read' = FALSE
    /\ UNCHANGED <<running, switches, db, imported,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, owed, asking, held,
                   next_port, next_dev, next_set>>

Corrupt ==
    /\ running = "new" /\ phase = "closed" /\ db = "ok"
    /\ db' = "damaged"
    /\ UNCHANGED <<running, phase, switches, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, owed, asking, held,
                   next_port, next_dev, next_set>>

Downgrade ==
    /\ running = "new" /\ phase = "closed" /\ switches < MaxSwitches
    /\ running' = "old" /\ switches' = switches + 1
    /\ UNCHANGED <<phase, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, owed, asking, held,
                   next_port, next_dev, next_set>>

Upgrade ==
    /\ running = "old" /\ phase = "closed" /\ switches < MaxSwitches
    /\ running' = "new" /\ switches' = switches + 1
    /\ UNCHANGED <<phase, db, imported, old_read,
                   devices, setting, rows, stamp_dev, stamp_set, stamp_rows,
                   old_valid, old_devices, old_setting, old_rows,
                   w_op, w_stage, confirmed_devs, forgotten, refused_devs,
                   confirmed_set, router, owed, asking, held,
                   next_port, next_dev, next_set>>

Next ==
    \/ OpenDamaged \/ OpenImport \/ OpenExisting
    \/ CommitPair \/ CommitForget \/ CommitSetting
    \/ MirrorAndConfirm \/ CrashBeforeMirror \/ MirrorThenCrash \/ MirrorFailRollback
    \/ StartMirrorEarly \/ CommitAfterMirror \/ CommitFailAfterMirror
    \/ BeginOpenWrite \/ BeginOpenFail
    \/ AskRouteChanged \/ AskGranted \/ AskRefused \/ AskUnheard
    \/ CloseHeld \/ GiveBackConfirmed \/ GiveBackSilent
    \/ OldOpen \/ OldPairDevice \/ OldForgetDevice \/ OldWriteSetting
    \/ OldOpenPort \/ OldGiveBackConfirmed
    \/ Restart \/ RetryReported \/ Corrupt \/ Downgrade \/ Upgrade

Spec == Init /\ [][Next]_vars

NoStartupCrash == phase # "crashed"
WriteAhead == asking # 0 => asking \in rows
OwedSynced == phase = "serving" /\ (running = "old" \/ db = "ok") =>
    owed \subseteq ServedRows /\ (held # 0 => held \in ServedRows)
\* Nothing either version confirmed is lost, and a device forgotten under either
\* version stays forgotten.
ConfirmedKept ==
    phase = "serving" /\ w_op = "none" =>
        /\ confirmed_devs \subseteq ServedDevices
        /\ ServedDevices \cap forgotten = {}
        /\ confirmed_set = ServedSetting
NoGhost ==
    phase = "serving" /\ w_op = "none" =>
        ServedDevices \cap refused_devs = {}
RouterTracked ==
    router # 0 /\ (running = "old" \/ db = "ok") =>
        /\ (phase = "serving" =>
              /\ router \in ServedRows
              /\ router \in owed \cup {held, asking})
        /\ (running = "new" /\ phase = "closed" /\ db = "ok" /\ RowStampMatches =>
              router \in rows)

DamagedRefused ==
    [][( (running = "new" /\ (db = "damaged" \/ (db = "absent" /\ ~old_valid)))
      \/ (running = "old" /\ ~old_valid) ) => phase' # "serving"]_vars
AtomicImport ==
    [][(running = "new" /\ db = "absent" /\ ~old_valid) => db' = "absent" /\ ~imported']_vars
\* Old files are read again on open only when a stamp differs.
ImportOnce ==
    [][(running = "new" /\ imported /\ phase = "closed" /\ phase' = "serving" /\ AllStampsMatch) =>
         ~old_read' /\ devices' = devices /\ rows' = rows /\ setting' = setting]_vars
=============================================================================
