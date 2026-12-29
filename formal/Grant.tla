------------------------------- MODULE Grant -------------------------------
EXTENDS Naturals

CONSTANTS KeepHeldRead, DropLeaseTimer, KeepInstall, CrossGrantReplace,
          DeferRevokedOpen, KeepQueued, KeepRefresh, SkipOpenExpiry,
          TrustExistingTimer, SkipDeviceOpenCheck, GuestsFillBoard,
          KeepUploadSpace, KeepDirectReport

VARIABLES now, ended, lease_timer, d_sock, g_s1, g_s2, g_over, s1_owner,
          d_work, upload_reserved, g_read, w_req, acted

vars == <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over, s1_owner,
          d_work, upload_reserved, g_read, w_req, acted>>

Grants == {"device", "guest", "worker"}
BoardMax == 3
OwnerKept == 1
GuestMax == BoardMax - OwnerKept

Live(p) == ~ended[p] /\ (p = "guest" => now = 0)
GuestLiveCount ==
  (IF g_s1 = "live" THEN 1 ELSE 0) +
  (IF g_s2 = "live" THEN 1 ELSE 0) +
  (IF g_over THEN 1 ELSE 0)
BoardSlots == (IF d_sock = "live" THEN 1 ELSE 0) + GuestLiveCount

Init ==
  /\ now = 0
  /\ ended = [p \in Grants |-> FALSE]
  /\ lease_timer = ~DropLeaseTimer
  /\ d_sock = "none" /\ g_s1 = "none" /\ g_s2 = "none" /\ g_over = FALSE
  /\ s1_owner = "none"
  /\ d_work = "none" /\ upload_reserved = FALSE
  /\ g_read = "none" /\ w_req = "none"
  /\ acted = FALSE

EndGuest ==
  /\ ended' = [ended EXCEPT !["guest"] = TRUE]
  /\ lease_timer' = FALSE
  /\ g_s1' = IF g_s1 = "live" THEN "closed" ELSE g_s1
  /\ g_s2' = IF g_s2 = "live" THEN "closed" ELSE g_s2
  /\ g_over' = FALSE
  /\ s1_owner' = IF s1_owner = "guest" THEN "none" ELSE s1_owner
  /\ g_read' = IF KeepHeldRead THEN g_read ELSE "none"

ClockTick ==
  /\ now = 0 /\ now' = 1
  /\ UNCHANGED <<ended, lease_timer, d_sock, g_s1, g_s2, g_over, s1_owner,
                 d_work, upload_reserved, g_read, w_req, acted>>

LeaseFire ==
  /\ now = 1 /\ lease_timer /\ ~ended["guest"]
  /\ EndGuest
  /\ UNCHANGED <<now, d_sock, d_work, upload_reserved, w_req, acted>>

Kick ==
  /\ ~ended["guest"]
  /\ EndGuest
  /\ UNCHANGED <<now, d_sock, d_work, upload_reserved, w_req, acted>>

Forget ==
  /\ ~ended["device"]
  /\ ended' = [ended EXCEPT !["device"] = TRUE]
  /\ d_sock' = IF d_sock = "live" THEN "closed" ELSE d_sock
  /\ s1_owner' = IF s1_owner = "device" THEN "none" ELSE s1_owner
  /\ d_work' = CASE d_work = "install" /\ KeepInstall -> "install"
                 [] d_work = "queued"  /\ KeepQueued  -> "queued"
                 [] d_work = "refresh" /\ KeepRefresh -> "refresh"
                 [] d_work = "upload"  /\ KeepUploadSpace -> "upload"
                 [] OTHER -> "none"
  /\ upload_reserved' = (d_work' = "upload")
  /\ w_req' = "none"
  /\ UNCHANGED <<now, lease_timer, g_s1, g_s2, g_over, g_read, acted>>

StopWorker ==
  /\ ~ended["worker"]
  /\ ended' = [ended EXCEPT !["worker"] = TRUE]
  /\ w_req' = IF KeepDirectReport THEN w_req ELSE "none"
  /\ UNCHANGED <<now, lease_timer, d_sock, g_s1, g_s2, g_over, s1_owner,
                 d_work, upload_reserved, g_read, acted>>

DeviceUpgrade ==
  /\ Live("device") /\ d_sock = "none" /\ d_sock' = "upgraded"
  /\ UNCHANGED <<now, ended, lease_timer, g_s1, g_s2, g_over, s1_owner,
                 d_work, upload_reserved, g_read, w_req, acted>>

DeviceOpen ==
  /\ d_sock = "upgraded"
  /\ IF (~ended["device"] \/ SkipDeviceOpenCheck) /\ BoardSlots < BoardMax
     THEN /\ d_sock' = "live"
          /\ s1_owner' = IF s1_owner = "none" THEN "device" ELSE s1_owner
     ELSE /\ d_sock' = "closed" /\ UNCHANGED s1_owner
  /\ UNCHANGED <<now, ended, lease_timer, g_s1, g_s2, g_over,
                 d_work, upload_reserved, g_read, w_req, acted>>

DeviceClose ==
  /\ d_sock = "live" /\ d_sock' = "closed"
  /\ s1_owner' = IF s1_owner = "device" THEN "none" ELSE s1_owner
  /\ UNCHANGED <<now, ended, lease_timer, g_s1, g_s2, g_over,
                 d_work, upload_reserved, g_read, w_req, acted>>

GuestUpgrade1 ==
  /\ Live("guest") /\ g_s1 = "none" /\ g_s1' = "upgraded"
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s2, g_over, s1_owner,
                 d_work, upload_reserved, g_read, w_req, acted>>

GuestOpen1 ==
  /\ g_s1 = "upgraded"
  /\ IF ended["guest"] THEN
       /\ g_s1' = IF DeferRevokedOpen THEN "live" ELSE "closed"
       /\ UNCHANGED <<ended, lease_timer, g_s2, g_over, s1_owner, g_read>>
     ELSE IF now = 1 THEN
       IF SkipOpenExpiry THEN
         /\ g_s1' = "live"
         /\ UNCHANGED <<ended, lease_timer, g_s2, g_over, s1_owner, g_read>>
       ELSE
         /\ ended' = [ended EXCEPT !["guest"] = TRUE]
         /\ lease_timer' = FALSE
         /\ g_s1' = "closed"
         /\ g_s2' = IF g_s2 = "live" THEN "closed" ELSE g_s2
         /\ g_over' = FALSE
         /\ s1_owner' = IF s1_owner = "guest" THEN "none" ELSE s1_owner
         /\ g_read' = IF KeepHeldRead THEN g_read ELSE "none"
     ELSE IF BoardSlots < BoardMax /\ GuestLiveCount < GuestMax THEN
       /\ g_s1' = "live"
       /\ UNCHANGED <<ended, lease_timer, g_s2, g_over, s1_owner, g_read>>
     ELSE
       /\ g_s1' = "closed"
       /\ UNCHANGED <<ended, lease_timer, g_s2, g_over, s1_owner, g_read>>
  /\ UNCHANGED <<now, d_sock, d_work, upload_reserved, w_req, acted>>

GuestTakeSession ==
  /\ Live("guest") /\ g_s1 = "upgraded" /\ s1_owner = "device" /\ d_sock = "live"
  /\ IF CrossGrantReplace THEN
       /\ d_sock' = "closed" /\ s1_owner' = "guest" /\ g_s1' = "live"
     ELSE
       /\ g_s1' = "closed" /\ UNCHANGED <<d_sock, s1_owner>>
  /\ UNCHANGED <<now, ended, lease_timer, g_s2, g_over,
                 d_work, upload_reserved, g_read, w_req, acted>>

GuestClose1 ==
  /\ g_s1 = "live" /\ g_s1' = "closed"
  /\ s1_owner' = IF s1_owner = "guest" THEN "none" ELSE s1_owner
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s2, g_over,
                 d_work, upload_reserved, g_read, w_req, acted>>

GuestUpgrade2 ==
  /\ Live("guest") /\ g_s1 = "live" /\ g_s2 = "none" /\ g_s2' = "upgraded"
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_over, s1_owner,
                 d_work, upload_reserved, g_read, w_req, acted>>

GuestOpen2 ==
  /\ g_s2 = "upgraded"
  /\ IF ended["guest"] THEN
       /\ g_s2' = "closed"
       /\ UNCHANGED <<ended, lease_timer, g_s1, g_over, s1_owner, g_read>>
     ELSE IF now = 1 THEN
       IF TrustExistingTimer /\ g_s1 = "live" /\ lease_timer THEN
         /\ g_s2' = "live"
         /\ UNCHANGED <<ended, lease_timer, g_s1, g_over, s1_owner, g_read>>
       ELSE
         /\ ended' = [ended EXCEPT !["guest"] = TRUE]
         /\ lease_timer' = FALSE
         /\ g_s1' = IF g_s1 = "live" THEN "closed" ELSE g_s1
         /\ g_s2' = "closed"
         /\ g_over' = FALSE
         /\ s1_owner' = IF s1_owner = "guest" THEN "none" ELSE s1_owner
         /\ g_read' = IF KeepHeldRead THEN g_read ELSE "none"
     ELSE IF BoardSlots < BoardMax /\ GuestLiveCount < GuestMax THEN
       /\ g_s2' = "live"
       /\ UNCHANGED <<ended, lease_timer, g_s1, g_over, s1_owner, g_read>>
     ELSE
       /\ g_s2' = "closed"
       /\ UNCHANGED <<ended, lease_timer, g_s1, g_over, s1_owner, g_read>>
  /\ UNCHANGED <<now, d_sock, d_work, upload_reserved, w_req, acted>>

GuestClose2 ==
  /\ g_s2 = "live" /\ g_s2' = "closed"
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_over, s1_owner,
                 d_work, upload_reserved, g_read, w_req, acted>>

GuestOpenExtra ==
  /\ Live("guest") /\ ~g_over /\ g_s1 = "live" /\ g_s2 = "live"
  /\ BoardSlots < BoardMax /\ (GuestsFillBoard \/ GuestLiveCount < GuestMax)
  /\ g_over' = TRUE
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, s1_owner,
                 d_work, upload_reserved, g_read, w_req, acted>>

GuestSocketAct ==
  /\ (g_s1 = "live" \/ g_s2 = "live")
  /\ IF Live("guest") THEN
       UNCHANGED vars
     ELSE IF ~ended["guest"] /\ ~DropLeaseTimer THEN
       /\ EndGuest
       /\ UNCHANGED <<now, d_sock, d_work, upload_reserved, w_req, acted>>
     ELSE
       /\ acted' = TRUE
       /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                      s1_owner, d_work, upload_reserved, g_read, w_req>>

DeviceSocketAct ==
  /\ d_sock = "live"
  /\ acted' = (acted \/ ~Live("device"))
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                 s1_owner, d_work, upload_reserved, g_read, w_req>>

HeldReadStart ==
  /\ Live("guest") /\ g_read = "none" /\ g_read' = "waiting"
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                 s1_owner, d_work, upload_reserved, w_req, acted>>

HeldReadWake ==
  /\ g_read = "waiting"
  /\ IF Live("guest") THEN
       /\ g_read' = "none"
       /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                      s1_owner, d_work, upload_reserved, w_req, acted>>
     ELSE IF ~ended["guest"] THEN
       /\ EndGuest
       /\ UNCHANGED <<now, d_sock, d_work, upload_reserved, w_req, acted>>
     ELSE
       /\ g_read' = "none" /\ acted' = TRUE
       /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                      s1_owner, d_work, upload_reserved, w_req>>

DeviceWorkStart(k) ==
  /\ Live("device") /\ d_work = "none" /\ d_work' = k
  /\ upload_reserved' = (k = "upload")
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                 s1_owner, g_read, w_req, acted>>

DeviceWorkFinish ==
  /\ d_work # "none" /\ d_work' = "none" /\ upload_reserved' = FALSE
  /\ acted' = (acted \/ ended["device"])
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                 s1_owner, g_read, w_req>>

DirectStart ==
  /\ Live("device") /\ Live("worker") /\ w_req = "none" /\ w_req' = "reading"
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                 s1_owner, d_work, upload_reserved, g_read, acted>>

DirectFinish ==
  /\ w_req = "reading" /\ w_req' = "none"
  /\ acted' = (acted \/ ended["worker"] \/ ended["device"])
  /\ UNCHANGED <<now, ended, lease_timer, d_sock, g_s1, g_s2, g_over,
                 s1_owner, d_work, upload_reserved, g_read>>

Idle ==
  /\ now = 1 /\ ended["device"] /\ ended["guest"] /\ ended["worker"]
  /\ d_sock # "upgraded" /\ g_s1 # "upgraded" /\ g_s2 # "upgraded"
  /\ d_work = "none" /\ g_read = "none" /\ w_req = "none"
  /\ UNCHANGED vars

Next ==
  \/ ClockTick \/ LeaseFire \/ Kick \/ Forget \/ StopWorker
  \/ DeviceUpgrade \/ DeviceOpen \/ DeviceClose \/ DeviceSocketAct
  \/ GuestUpgrade1 \/ GuestOpen1 \/ GuestTakeSession \/ GuestClose1
  \/ GuestUpgrade2 \/ GuestOpen2 \/ GuestClose2 \/ GuestOpenExtra \/ GuestSocketAct
  \/ HeldReadStart \/ HeldReadWake
  \/ \E k \in {"install", "queued", "refresh", "upload"} : DeviceWorkStart(k)
  \/ DeviceWorkFinish
  \/ DirectStart \/ DirectFinish
  \/ Idle

Spec == Init /\ [][Next]_vars

NoActAfterEnd == ~acted
NoLiveAfterEnd ==
  /\ (ended["device"] => d_sock # "live")
  /\ (ended["guest"] => g_s1 # "live" /\ g_s2 # "live" /\ ~g_over)
ExpiryClosed ==
  (now = 1 /\ ~lease_timer) => (ended["guest"] /\ g_s1 # "live" /\ g_s2 # "live")
SpaceReleased == ended["device"] => ~upload_reserved
Bounded == BoardSlots <= BoardMax
OwnerRoom == GuestLiveCount <= GuestMax
NoLateOpen ==
  [][ /\ ((d_sock = "upgraded" /\ d_sock' = "live") => Live("device"))
      /\ ((g_s1 = "upgraded" /\ g_s1' = "live") => Live("guest"))
      /\ ((g_s2 = "upgraded" /\ g_s2' = "live") => Live("guest")) ]_vars
SessionOwned ==
  [][ \A p, q \in {"device", "guest"} :
        p # q /\ s1_owner = p /\ ~ended'[p] => s1_owner' # q ]_vars
=============================================================================
