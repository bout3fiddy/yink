----------------------------- MODULE Release -----------------------------
EXTENDS Naturals
\* A push can overtake a gate. A tag names exactly the version commit
\* tested. A partial installation must never produce a success record.
CONSTANTS StaleTag, EarlyPublish, IgnoreFailure
CONSTANTS InlineValues, DefaultFolder, ResetState, SkipCheck, SplitSwitch
CONSTANTS UncheckedCli, BlockFromBoard, LeaveUpdating, ExpireLiveLock, TrustReusedPid,
          LeaveOnChildExit, RewriteHandoffAt, SystemdSimple, UnwatchedSystemd, ForgetLockHandoff
VARIABLES main, candidate, passed, tagged, published, install, downloaded, exitOk
VARIABLES active, boardWait, boardActive, handoffKept, aged
VARIABLES original, settings, process, staged, pending, live, running, folder, place, saved
release == <<main,candidate,passed,tagged,published>>
update == <<install,downloaded,exitOk,active,boardWait,boardActive,handoffKept,aged>>
board == <<running,folder,place,saved>>
host == <<original,settings,process,staged,pending,live,board>>
vars == <<release,update,host>>

\* Commit 1 is installed. A build holds both the command and its matching page.
Build(id) == [command |-> id, page |-> id]
History == {"chat","draft","lane draft","reads","version"}
Values == [data |-> original, key |-> "private"]
Init == /\ main = 1 /\ candidate = 0 /\ passed = 0 /\ tagged = 0
        /\ published = FALSE /\ install = "idle" /\ downloaded = FALSE /\ exitOk = FALSE
        /\ active = 0 /\ boardWait = FALSE /\ boardActive = FALSE
        /\ handoffKept = FALSE /\ aged = FALSE
        /\ original \in {"default","custom"} /\ folder = original
        /\ settings = [data |-> "", key |-> ""] /\ process = {}
        /\ staged = 0 /\ pending = 0 /\ live = Build(1) /\ running = 1
        /\ place \in {"kept","retired"} /\ saved = History
Push == /\ main < 3 /\ main' = main+1
        /\ UNCHANGED <<candidate,passed,tagged,published,update,host>>
Bump == /\ candidate = 0 /\ main < 3 /\ main' = main+1 /\ candidate' = main'
        /\ UNCHANGED <<passed,tagged,published,update,host>>
Green == /\ candidate > 0 /\ passed' = candidate
         /\ UNCHANGED <<main,candidate,tagged,published,update,host>>
Tag == /\ passed # 0 /\ tagged = 0 /\ tagged' = IF StaleTag THEN main ELSE passed
       /\ UNCHANGED <<main,candidate,passed,published,update,host>>
Publish == /\ (tagged # 0 \/ EarlyPublish) /\ published' = TRUE
           /\ UNCHANGED <<main,candidate,passed,tagged,update,host>>

\* Capture the effective settings once. Both launch paths refer to the same private file,
\* and at most one updater runs at a time across CLI and board launches, even past the handoff window.
StartCli ==
    /\ published /\ live = Build(1) /\ active < 2
    /\ (install \in {"idle","failed"} /\ active = 0 /\ ~boardWait)
       \/ UncheckedCli \/ (ExpireLiveLock /\ aged)
    /\ install' = "updating" /\ active' = active + 1
    /\ IF active = 0 THEN
         /\ downloaded' = FALSE /\ exitOk' = FALSE /\ aged' = FALSE
         /\ settings' = Values /\ process' = IF InlineValues THEN {Values.key} ELSE {"file"}
         /\ staged' = 0 /\ pending' = 0
       ELSE UNCHANGED <<downloaded,exitOk,aged,settings,process,staged,pending>>
    /\ UNCHANGED <<release,boardWait,boardActive,handoffKept,original,live,board>>
BoardLaunch ==
    /\ published /\ ~boardWait /\ live = Build(1)
    /\ (install \in {"idle","failed"} /\ active = 0) \/ (ExpireLiveLock /\ aged)
    /\ install' = "updating" /\ boardWait' = TRUE
    /\ IF active = 0 THEN
         /\ downloaded' = FALSE /\ exitOk' = FALSE /\ aged' = FALSE
         /\ settings' = Values /\ process' = IF InlineValues THEN {Values.key} ELSE {"file"}
         /\ staged' = 0 /\ pending' = 0
       ELSE UNCHANGED <<downloaded,exitOk,aged,settings,process,staged,pending>>
    /\ UNCHANGED <<release,active,boardActive,handoffKept,original,live,board>>
LaunchFail ==
    /\ published /\ install \in {"idle","failed"} /\ active = 0 /\ ~boardWait /\ live = Build(1)
    /\ install' = IF LeaveUpdating THEN "updating" ELSE "failed"
    /\ downloaded' = FALSE /\ exitOk' = FALSE
    /\ settings' = Values /\ process' = IF InlineValues THEN {Values.key} ELSE {"file"}
    /\ staged' = 0 /\ pending' = 0
    /\ UNCHANGED <<release,active,boardWait,boardActive,handoffKept,aged,original,live,board>>
BoardClaim ==
    /\ boardWait /\ boardWait' = FALSE
    /\ LET claimed == ~(BlockFromBoard /\ install = "updating")
       IN /\ active' = IF ~claimed THEN active ELSE IF active < 2 THEN active + 1 ELSE active
          /\ boardActive' = IF claimed THEN TRUE ELSE boardActive
          /\ handoffKept' = IF claimed THEN ~RewriteHandoffAt ELSE handoffKept
    /\ UNCHANGED <<release,install,downloaded,exitOk,aged,original,settings,process,staged,pending,live,board>>
\* A detached board updater that exits before claiming its lock settles the handoff
\* record to failed when no other updater is active.
BoardExitEarly ==
    /\ boardWait /\ boardWait' = FALSE
    /\ install' = IF active > 0 THEN install
                  ELSE IF LeaveOnChildExit \/ UnwatchedSystemd THEN "updating" ELSE "failed"
    /\ UNCHANGED <<release,downloaded,exitOk,active,boardActive,handoffKept,aged,
                   original,settings,process,staged,pending,live,board>>
\* On Linux, systemd-run with Type=exec waits until execve succeeds; Type=simple exits 0
\* before execve so a failed execve leaves install updating with no live updater.
BoardExecFail ==
    /\ boardWait /\ boardWait' = FALSE
    /\ install' = IF active > 0 THEN install
                  ELSE IF SystemdSimple THEN "updating" ELSE "failed"
    /\ UNCHANGED <<release,downloaded,exitOk,active,boardActive,handoffKept,aged,
                   original,settings,process,staged,pending,live,board>>
\* A board updater killed after claiming its lock is settled by its observer (the parent
\* callback or systemd unit watcher) only while it preserved the handoff timestamp.
BoardCrash ==
    /\ install = "updating" /\ active > 0 /\ boardActive /\ ~boardWait
    /\ active' = active - 1
    /\ aged' = IF active = 1 THEN FALSE ELSE aged
    /\ install' = IF active = 1 /\ handoffKept /\ ~UnwatchedSystemd THEN "failed" ELSE install
    /\ boardActive' = FALSE /\ handoffKept' = FALSE
    /\ staged' = 0 /\ pending' = 0
    /\ UNCHANGED <<release,downloaded,exitOk,boardWait,original,settings,process,live,board>>
\* An aged board updater that wins the lock after a retry rewrote the handoff adopts the
\* retry's timestamp; if it crashes, its observer settles the handoff via the lock's owner
\* timestamp instead of leaving install updating.
BoardAdoptCrash ==
    /\ install = "updating" /\ active > 0 /\ boardActive /\ ~boardWait
    /\ active' = active - 1
    /\ aged' = IF active = 1 THEN FALSE ELSE aged
    /\ install' = IF active = 1 /\ handoffKept /\ ~UnwatchedSystemd /\ ~ForgetLockHandoff
                  THEN "failed" ELSE install
    /\ boardActive' = FALSE /\ handoffKept' = FALSE
    /\ staged' = 0 /\ pending' = 0
    /\ UNCHANGED <<release,downloaded,exitOk,boardWait,original,settings,process,live,board>>
\* A slow install can run past updating_ms_max while its process remains alive.
LongRun ==
    /\ active > 0 /\ ~aged /\ aged' = TRUE
    /\ UNCHANGED <<release,install,downloaded,exitOk,active,boardWait,boardActive,handoffKept,host>>
\* A complete transfer can contain an old build or an incomplete package (4).
Fetch ==
    /\ install = "updating" /\ active > 0 /\ ~downloaded /\ downloaded' = TRUE
    /\ staged' \in {1,tagged,4}
    /\ UNCHANGED <<release,install,exitOk,active,boardWait,boardActive,handoffKept,aged,
                   original,settings,process,pending,live,board>>
Check ==
    /\ install = "updating" /\ active > 0 /\ downloaded /\ pending = 0
    /\ (staged = tagged \/ SkipCheck) /\ pending' = staged
    /\ UNCHANGED <<release,update,original,settings,process,staged,live,board>>
\* One rename publishes the checked tree. No reader follows the pending link.
Switch ==
    /\ install = "updating" /\ active > 0 /\ pending # 0 /\ live = Build(1)
    /\ live' = IF SplitSwitch THEN [live EXCEPT !.command = pending] ELSE Build(pending)
    /\ UNCHANGED <<release,update,original,settings,process,staged,pending,board>>
\* The first open after a switch, or any later restart, reads from the stable home.
Restart ==
    /\ install # "idle" /\ running' = live.command
    /\ folder' = IF DefaultFolder THEN "default" ELSE settings.data
    /\ LET retired == running' # 1 /\ place = "retired"
       IN /\ place' = IF retired THEN "none" ELSE place
          /\ saved' = IF retired /\ ResetState THEN {} ELSE saved
    /\ UNCHANGED <<release,update,original,settings,process,staged,pending,live>>
\* Interruption at any step loses the pending link. The published tree survives even
\* when the installer dies between rename and confirmation.
Complete ==
    /\ install = "updating" /\ active > 0 /\ exitOk' \in BOOLEAN
    /\ install' = IF IgnoreFailure \/ (exitOk' /\ downloaded /\ running = tagged)
                  THEN "done" ELSE "failed"
    /\ active' = active - 1
    /\ aged' = IF active = 1 THEN FALSE ELSE aged
    /\ boardActive' = IF active = 1 THEN FALSE ELSE boardActive
    /\ handoffKept' = IF active = 1 THEN FALSE ELSE handoffKept
    /\ staged' = 0 /\ pending' = 0
    /\ UNCHANGED <<release,downloaded,boardWait,original,settings,process,live,board>>

\* A crashed updater's stale lock with a reused PID is reclaimed via process-start identity,
\* never keeping install updating with no live updater.
CrashReuse ==
    /\ install = "updating" /\ active > 0
    /\ active' = active - 1
    /\ aged' = IF active = 1 THEN FALSE ELSE aged
    /\ boardActive' = IF active = 1 THEN FALSE ELSE boardActive
    /\ handoffKept' = IF active = 1 THEN FALSE ELSE handoffKept
    /\ install' = IF active = 1 /\ ~TrustReusedPid THEN "failed" ELSE install
    /\ staged' = 0 /\ pending' = 0
    /\ UNCHANGED <<release,downloaded,exitOk,boardWait,original,settings,process,live,board>>

Next == Push \/ Bump \/ Green \/ Tag \/ Publish \/ StartCli \/ BoardLaunch \/ LaunchFail
        \/ BoardClaim \/ BoardExitEarly \/ BoardExecFail \/ BoardCrash \/ BoardAdoptCrash
        \/ LongRun \/ Fetch \/ Check \/ Switch \/ Complete \/ CrashReuse \/ Restart
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars /\ WF_vars(Restart)
ExactCommit == tagged # 0 => tagged = passed /\ tagged = candidate
Built == published => tagged # 0
Installed == install = "done" => downloaded /\ exitOk /\ published /\ running = tagged
Private == install # "idle" => settings = Values /\ process = {"file"}
SameFolder == folder = original
Preserved == saved = History
Checked == pending # 0 => downloaded /\ pending = staged /\ staged = tagged
Whole == live = Build(1) \/ live = Build(tagged)
OneUpdater == active <= 1
UpdatingRuns == install = "updating" => active > 0 \/ boardWait
Authorized == [][live' = live \/ (live = Build(1) /\ pending # 0 /\ pending = tagged)]_vars
Reopens == (live # Build(1)) ~> (running = tagged /\ place # "retired")
=============================================================================
