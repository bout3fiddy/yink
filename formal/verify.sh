#!/bin/sh
# Manual only. No downloads, repository writes, global settings or background workers.
set -eu
: "${TLA_JAR:?Set TLA_JAR to an absolute path to tla2tools.jar}"
cd "$(dirname "$0")"
source_dir=$PWD
bun "$source_dir/inventory.ts"
bun "$source_dir/states/check.ts"
work=$(mktemp -d "${TMPDIR:-/tmp}/yink-tlc.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
cp ./*.tla ./*.cfg "$work/"
cd "$work"
check() {
  model=$1
  config=$2
  expected=$3
  echo "$model: $config"
  status=0
  set --
  if [ "$expected" = pass ]; then
    case "$config" in
      Queued|Turns|History|Tasks|Admission|Speech|Chat|Library|Pairing|Agents|Opening|Media|Composers|Roads|Held|Workspace|selection|voice|Rtc|Frames|Png)
        set -- -dump dot,actionlabels "$config" ;;
    esac
  fi
  "${JAVA:-java}" -XX:+UseParallelGC -Xmx512m -cp "$TLA_JAR" tlc2.TLC -workers 1 \
    -noGenerateSpecTE "$@" -config "$config.cfg" "$model.tla" > "$config.log" 2>&1 || status=$?
  if [ "$expected" = pass ]; then
    if [ "$status" -eq 0 ] && grep -q 'No error has been found' "$config.log"; then
      grep 'distinct states found, 0 states left' "$config.log" | tail -1
      return
    fi
  elif [ "$status" -ne 0 ] && grep -Eq "(Invariant|Action property) $expected is violated" "$config.log"; then
    echo "  Caught $expected as expected"
    if [ "${TRACES:-0}" = 1 ]; then sed -n '/^Error:/,$p' "$config.log"; fi
    return
  fi
  cat "$config.log"
  exit 1
}
mutate() {
  sed "s/^  $2 = FALSE$/  $2 = TRUE/" "$1.cfg" > "$2.cfg"
  check "$1" "$2" "$3"
}

check Frames Frames pass
bun "$source_dir/frames.ts"
mutate Frames DropOnPing Alive
mutate Frames FakePing Whole
mutate Frames MixLanes Independent
mutate Frames AllowOverflow Bounded
mutate Frames FreePing Limited

check Png Png pass
bun "$source_dir/png.ts"
mutate Png LateFlush Coverage
mutate Png LoseSpill Coverage

check Rtc Rtc pass
bun "$source_dir/rtc.ts"
mutate Rtc EarlyData Admitted
mutate Rtc Reopen Unique
mutate Rtc RepeatAnswer Once
mutate Rtc EchoClose SingleClose
mutate Rtc LateAnswer Owned

check PeerSlots PeerSlots pass
mutate PeerSlots FreeOnClose Capacity
mutate PeerSlots StaleReply Revoked
mutate PeerSlots FailedProbe Available
if [ "${NATIVE_ONLY:-0}" = 1 ]; then exit 0; fi

check Gate Gate pass
mutate Gate TrustMissing Conservative
mutate Gate DropSecond Covered
mutate Gate SkipUI AllScreens
mutate Gate AcceptBranch MainOnly
mutate Gate TrustLocal Preliminary
mutate Gate AbortOnNotice KeepRunning
mutate Gate ForgetNotice StillFailed
mutate Gate IgnoreFailure Complete

check Requests Requests pass
# The adapter queues one request before it starts comparing successors.
sed 's/Full = TRUE/Full = FALSE/' Requests.cfg > Queued.cfg
check Requests Queued pass
bun "$source_dir/compare.ts" Queued.dot
mutate Requests KeepSplit AskOnce
mutate Requests ExposeEarly Exposed
mutate Requests KeepDraft DraftSafe
mutate Requests KeepQuestion QuestionSafe

check Drafts Drafts pass
mutate Drafts EvictFirst Retained
mutate Drafts ForgetRollback Retained
mutate Drafts ClipText CompleteText

check Claims Claims pass
sed 's/Managed = FALSE/Managed = TRUE/' Claims.cfg > Members.cfg
check Claims Members pass
mutate Claims DropReplay Ownership
mutate Claims CutAll OnlyTarget
mutate Claims AllowStale Confirmed
mutate Claims DropOnEnd KeptUntilHeard
mutate Claims DropOnRefusal KeptUntilHeard
mutate Claims DropOnRestart KeptUntilHeard
mutate Claims AnswerFirst Delivers
mutate Claims NeedAnchor Delivers
mutate Claims RerunUnknown OneRun
mutate Claims AskFirst PersonLast
mutate Claims TakeOld Stable

check Revisions Revisions pass
mutate Revisions AckEarly Durable
mutate Revisions RetryExpired NoReturn
mutate Revisions IgnoreRoom Settled
mutate Revisions SplitCommit Durable

check WorkspaceStore WorkspaceStore pass
mutate WorkspaceStore PublishFirst Durable
mutate WorkspaceStore DropUserWork UserWork
mutate WorkspaceStore SkipCold Clean
mutate WorkspaceStore ForgetPending Clean

check Follow Follow pass
mutate Follow ReuseSeq Inserted
mutate Follow StaleWrite Visible
mutate Follow DropNewest Inserted
mutate Follow CarryPage Scoped
mutate Follow LowerRead Monotone
mutate Follow DropRead StaysRead
mutate Follow ForgetAll Kept
mutate Follow KeepEvictedSeen Bounded

check FollowEpoch FollowEpoch pass
mutate FollowEpoch IgnoreEpochReset NoMissedRecovery
mutate FollowEpoch IgnoreEpochOnPoll NoMissedRecovery
mutate FollowEpoch KeepOldSeq NoStaleSameEpoch
mutate FollowEpoch AcceptRetiredEpoch NoRollback
mutate FollowEpoch AcceptLegacyAfterEpoch NoRollback
mutate FollowEpoch AcceptSkippedEpoch NoRollback
mutate FollowEpoch AcceptSkippedPost NoRollback

check Tasks Tasks pass
mutate Tasks CrossBoard Independent
mutate Tasks DropKept Preserved
mutate Tasks BypassMute Silence
mutate Tasks AcceptLate Retired

check History History pass
mutate History EarlyDrain Both
mutate History LeakTimer Effects
mutate History ForgetForeign Cancel

check Admission Admission pass
mutate Admission Reissue Once
mutate Admission KeepAccess Access
mutate Admission WrongBoard Scoped

check InFlight InFlight pass
mutate InFlight ActUnasked Still
mutate InFlight AnswerUnasked Quiet
mutate InFlight OpenUnasked Closed
mutate InFlight LeaveOpen Closed
mutate InFlight LapseEarly Kept

check Clock Clock pass
mutate Clock OrderByWall OrderScoped
mutate Clock RepairLocalOnly OrderScoped
mutate Clock DropSeqOnWriteFail OrderScoped
mutate Clock SkipTopSeq OrderScoped
mutate Clock SplitEqualOnCompact CompactOrder
mutate Clock IgnoreCompactWriteFail CompactOrder
mutate Clock LeaseByWall FullLease
mutate Clock SkipInboundCheck NoExpiredWrite
mutate Clock DeadlineByWall SaveDeadlineOk
mutate Clock SkipOutboundCheck NoExpiredRead
mutate Clock CodeByWall CodeExpiry

check Slots Slots pass
mutate Slots GuestsFill OwnerRoom

check Grant Grant pass
mutate Grant KeepHeldRead NoActAfterEnd
mutate Grant DropLeaseTimer ExpiryClosed
mutate Grant KeepInstall NoActAfterEnd
mutate Grant CrossGrantReplace SessionOwned
mutate Grant DeferRevokedOpen NoLiveAfterEnd
mutate Grant KeepQueued NoActAfterEnd
mutate Grant KeepRefresh NoActAfterEnd
mutate Grant SkipOpenExpiry NoLateOpen
mutate Grant TrustExistingTimer NoLateOpen
mutate Grant SkipDeviceOpenCheck NoLiveAfterEnd
mutate Grant GuestsFillBoard OwnerRoom
mutate Grant KeepUploadSpace SpaceReleased
mutate Grant KeepDirectReport NoActAfterEnd

check Chat Chat pass
mutate Chat Remount SameRow
mutate Chat Rekey Once
mutate Chat WipeField LaterWords
mutate Chat EchoBoth Once
mutate Chat ReadOnPoll ReadRequiresView

check Speech Speech pass
mutate Speech PartialFinal Words
mutate Speech KeepInterim Clears
mutate Speech LeakAudio Privacy

check VoiceKeep VoiceKeep pass
mutate VoiceKeep ByRequest Sealed
mutate VoiceKeep AddToday Retained
mutate VoiceKeep TrustBlob Admitted
mutate VoiceKeep TrustFragment Admitted
mutate VoiceKeep ScanRows Indexed
mutate VoiceKeep ChargeAgain Atomic
mutate VoiceKeep ChargeFragment Atomic
mutate VoiceKeep CheckFirst Admitted
mutate VoiceKeep IgnoreBare Admitted
mutate VoiceKeep IgnoreReadError ReadSafe
mutate VoiceKeep Estimate Atomic
mutate VoiceKeep PublishEarly Sealed
mutate VoiceKeep BillReplay Exact
mutate VoiceKeep SweepOne Sealed
mutate VoiceKeep AdoptLoose Unlinked
mutate VoiceKeep IgnoreAdded RoundTrip
mutate VoiceKeep KeepRemoved RoundTrip
mutate VoiceKeep BillAdoptionTwice Exact
mutate VoiceKeep DropReplay Retried
mutate VoiceKeep OneRetry Retried

check Workspace Workspace pass
mutate Workspace Reroute Scoped
mutate Workspace OldPaint NoRegression
mutate Workspace SkipReview Review
mutate Workspace LateWrite NoClobber
mutate Workspace EarlyCheck Finished

check Library Library pass
mutate Library AllowCycle Tree
mutate Library DeleteContents Survives
mutate Library IgnoreOrigin StaleRefused

check Pairing Pairing pass
mutate Pairing LeaveCode Revoke
mutate Pairing Volatile Persist
mutate Pairing ExtraUse Spent

check HomeFile HomeFile pass
mutate HomeFile CrashOnDamaged NoStartupCrash
mutate HomeFile ResetOnDamaged DamagedRefused
mutate HomeFile HalfImportOnError AtomicImport
mutate HomeFile AskBeforeWrite WriteAhead
mutate HomeFile DropOnWriteFail RouterTracked
mutate HomeFile DropOnRouteChange RouterTracked
mutate HomeFile DropOnRefusal RouterTracked
mutate HomeFile DropOnSilentClose RouterTracked
mutate HomeFile ReimportOnOpen ImportOnce
mutate HomeFile SkipMirror ConfirmedKept
mutate HomeFile MirrorBeforeCommit NoGhost
mutate HomeFile IgnoreStamp ConfirmedKept

for mode in voice selection; do
  sed "s/Mode = \"guest\"/Mode = \"$mode\"/" Workspace.cfg > "$mode.cfg"
  check Workspace "$mode" pass
done
bun "$source_dir/flows.ts"
bun "$source_dir/clients.ts"
bun "$source_dir/communication.ts"
bun "$source_dir/host.ts"

check Folders Folders pass
mutate Folders Inherit BoardStart

check Agents Agents pass
mutate Agents ShortWalk NoRing
mutate Agents LoseQueue NoRing

check Sketches Sketches pass
mutate Sketches ClearAll Owned

check LiveViews LiveViews pass
mutate LiveViews LateBuild NoStale
mutate LiveViews LateStop NoStale
mutate LiveViews KeepOld Current
mutate LiveViews LeakPage Clean
mutate LiveViews DoubleInput OneTarget
mutate LiveViews LoseField Stable
mutate LiveViews PublishEvent Private
mutate LiveViews SaveLive NoRows
mutate LiveViews PassOlder Latest
mutate LiveViews ShareSlot Latest

check Canvas Canvas pass
mutate Canvas IgnoreHash UnchangedTarget
mutate Canvas SkipHead Latest
mutate Canvas ReuseRoot NoOldWrites
mutate Canvas PartialEdit Whole
mutate Canvas AckEarly AckedKept
mutate Canvas AckFailed AckedKept
mutate Canvas FailAsError AckedKept

check Media Media pass
mutate Media SweepNamed Available
mutate Media DropShared Available
mutate Media ExposePart Available

check Scripts Scripts pass
mutate Scripts TrustShape Consent
mutate Scripts IgnoreLock Locked
mutate Scripts HalfBatch Atomic
mutate Scripts EditStage ReadOnly
mutate Scripts SkipHeld Held
mutate Scripts EditAway InView

check Roads Roads pass
mutate Roads RetryPost NoAutoPost
mutate Roads BypassBlock Blocked
mutate Roads RetryFallback RetryLine
mutate Roads AcceptData OnlyDirect
mutate Roads StopPolling Retry
mutate Roads Recount Once
mutate Roads AckNew Snapshot
mutate Roads ReserveLate Once

check Rendezvous Rendezvous pass
mutate Rendezvous KeepList MacAlone
mutate Rendezvous ResetIds DisjointIds
mutate Rendezvous DropStreamOnly SocketsTracked
mutate Rendezvous KeepMacOnOversize MacOversizeCloses
mutate Rendezvous ServeUnchecked CheckedApp

bun "$source_dir/roads.ts"

check Held Held pass
mutate Held ByNumber NoLate
mutate Held KeepReading Released
mutate Held ForgetCancel Owned
mutate Held DrainEarly Complete
bun "$source_dir/held.ts"

check LineQueue LineQueue pass
mutate LineQueue DropHandoff NoIdleVacancy
mutate LineQueue AllowJump Bounded
mutate LineQueue BoolReserve Bounded

check AutoSend AutoSend pass
mutate AutoSend ForgetBegun NothingLost
mutate AutoSend SendSpeaking Rested
mutate AutoSend DropRefused NothingLost
mutate AutoSend SkipStopped First
mutate AutoSend CloseSpoken NothingLost
mutate AutoSend ForgetLinger Lingers
mutate AutoSend OneStopped NothingLost
check Ear Ear pass
mutate Ear KeepSpeech OwnSpeech
mutate Ear SharedWake Wakeable
mutate Ear SharedLoud Audible
mutate Ear TopTaps Audible
mutate Ear KeepTimer Together
mutate Ear LateOpen Allowed
mutate Ear LateGrant Together
mutate Ear LateAnswer Retired
check Wake Wake pass
mutate Wake ClearOnCrash AtMostOnce
mutate Wake SendFirst Fenced
mutate Wake CountEarly Evidence
mutate Wake LateReply Final

check Workflows Workflows pass
mutate Workflows ForgetKey OnePerKey
mutate Workflows FreshId AtMostOnce
mutate Workflows ForgetNoted OneOutcome
mutate Workflows IgnoreOff StartsOnlyOn
mutate Workflows TakeTaken OneTaker
mutate Workflows BoardTakes OwnModel
mutate Workflows ReauthFailed CurrentAttempt

check Resume Resume pass
mutate Resume CountDial Listened
mutate Resume CountHearing Listened
mutate Resume KeepQuiet Listened
mutate Resume OmitHelperStep Visible
mutate Resume CountRestart StillQuiet
mutate Resume KeepWorker Owned
mutate Resume RestartAfterStop Owned
mutate Resume OldProgress Current

check Asleep Asleep pass
mutate Asleep OverCap Bounded
mutate Asleep SkipDiskScan RemovedClean
mutate Asleep SkipCloseSweep RemovedClean
mutate Asleep SkipRetireSweep RemovedClean
mutate Asleep CapRetireSweep RemovedClean
mutate Asleep SkipHandoffSweep RemovedClean
mutate Asleep IgnoreOwnerOnSweep RemovedClean
mutate Asleep WipeNewOwner ReplacementKept
mutate Asleep RetireWaking KeepWaking
mutate Asleep RetireClaimedEarly KeepWaking
mutate Asleep DropLostOnRequest NoStrandedLost
mutate Asleep KeepLostWhenKept NoStrandedLost

check Schedule Schedule pass
mutate Schedule SplitDue DueAhead
mutate Schedule CatchUp MissedOnce
mutate Schedule IgnoreOff StartsOnlyOn
mutate Schedule IgnoreWindow InWindow
mutate Schedule SkipMissed MissedRun

bun "$source_dir/agents.ts"
bun "$source_dir/extensions.ts"

check Previews Previews pass
mutate Previews TrustDisk Current
mutate Previews TrustStart Authorized

check Opening Opening pass
check FirstPage FirstPage pass
mutate FirstPage LayOutFirst Visible
mutate FirstPage UseBookmark Visible
mutate FirstPage ResetTurn Local

check Visit Visit pass
mutate Visit WaitForPaint Synchronous
mutate Visit DoubleClose Once
mutate Visit StartLate NoLate

check PlaceTurn PlaceTurn pass
mutate PlaceTurn DeliverEarly Local
mutate PlaceTurn LoseNewer Latest
mutate PlaceTurn KeepDetail Selected
mutate PlaceTurn SuppressEcho Latest

check UpdateDot UpdateDot pass
mutate UpdateDot KeepOld Owned
mutate UpdateDot BothAsk Shared
mutate UpdateDot AcceptLate Current

check News News pass
mutate News NoRecheck Fresh
mutate News KeepSince Honest
mutate News AcceptLate NoUndo
mutate News Linger Left

check Reading Reading pass
mutate Reading MissSwap Visible
mutate Reading ForceFollow Preserved

check Join Join pass
mutate Join EarlyReply Admitted
mutate Join RepeatJoin Single
mutate Join SkipMatch Matching
mutate Opening EarlyWhole Complete
mutate Opening ResumePartial Reconnect
mutate Opening SkipFlush Ordered
mutate Opening HurryKeepsWaits Progress

check Pages Pages pass
mutate Pages EmptyPad HasPage
mutate Pages ShareCursor Independent
mutate Pages TrustGone Active
check PageFolders PageFolders pass
mutate PageFolders DeleteCascade PagesKept
mutate PageFolders TrustMeta ShownListed

check Contacts Contacts pass
mutate Contacts InkOnPinch NoGhostInk
mutate Contacts Sticky Released
mutate Contacts ForgetPen PenWins

check TouchWake TouchWake pass
mutate TouchWake NoLateSuppress NoDoubleClick
mutate TouchWake SuppressKeyboard NoSwallowedKeyboard
mutate TouchWake SuppressOther NoSwallowedOther
mutate TouchWake KeepSuppressForever NoSwallowedAfterExpiry
mutate TouchWake CancelOnBegan NoLostTap
mutate TouchWake CancelAllOnClick NoLostTap
mutate TouchWake CancelOnSynthetic NoLostTap
mutate TouchWake ClearOnBlank NoDoubleClick
mutate TouchWake ClearOnDrag NoDoubleClick
mutate TouchWake ClearOnFollowUpTap NoDoubleClick
mutate TouchWake CancelPendingOnKey NoLostTap
mutate TouchWake DoubleSchedule NoDoubleClick
mutate TouchWake DropSecondFallback NoLostTap
mutate TouchWake DropRapidSameSource NoLostTap
mutate TouchWake IgnoreHomeReplay NoDoubleClick
mutate TouchWake CancelPendingOnMouse NoLostTap
mutate TouchWake SwallowMouse NoSwallowedMouse
mutate TouchWake EvictSuppressed NoDoubleClick
mutate TouchWake RecoverBesidePointer NoDoubleClick
mutate TouchWake KeepTouchOnHide NoDoubleClick
mutate TouchWake ExpireSeenBeforeLift NoDoubleClick

check JournalSwitch JournalSwitch pass
mutate JournalSwitch PublishEarly Published
mutate JournalSwitch ReadTemp Published
mutate JournalSwitch DropOld Preserved

check BoardFile BoardFile pass
mutate BoardFile IgnoreStamp NothingLost
mutate BoardFile AckUnmirrored NothingLost
mutate BoardFile RefuseAfterMirror NoGhost
mutate BoardFile SplitImport NothingLost
mutate BoardFile RemoveOld NothingLost

check TurnReview TurnReview pass
mutate TurnReview GuessTime FollowsAnswer
mutate TurnReview ForgetGroup FollowsAnswer

check Marks Marks pass
mutate Marks ClobberTab Retained
mutate Marks DropOlder Retained
mutate Marks EvictLive Retained
mutate Marks Unbounded Bounded
mutate Marks NoFreshLive Retained
mutate Marks StaleWins Retained

check VoiceMeter VoiceMeter pass
mutate VoiceMeter Unbounded Bounded
mutate VoiceMeter KillAtCap AliveWhileReadable
mutate VoiceMeter LeakPaused NoStaleAudio
mutate VoiceMeter IgnoreDiscarded StreakExact
mutate VoiceMeter KeepCallLatch FallbackReady
mutate VoiceMeter LeakOnStop Bounded
mutate VoiceMeter IgnoreOrphan Bounded
mutate VoiceMeter KeepSilence FreshSilence
mutate VoiceMeter FreshBudget Bounded

check Approvals Approvals pass
mutate Approvals SplitWrite Atomic
mutate Approvals MintAgain Once
mutate Approvals IgnoreEdit Exact
mutate Approvals LateDecision Authorized

check Turns Turns pass
bun "$source_dir/turns.ts"
mutate Turns JoinOnSend EchoOnly
mutate Turns StopWaiting Targets
mutate Turns ForgetStop Targets
mutate Turns ForgetAnswered OneAnswer
mutate Turns GuestSteers Isolated

check Gestures Gestures pass
mutate Gestures KeepPan PanOnly
mutate Gestures LateHold CanHold
mutate Gestures StickyZoom Recovered
mutate Gestures IgnoreRest Rested
mutate Gestures CarrySpeed Timed

check TabSession TabSession pass
mutate TabSession ForgetProbe Watched
mutate TabSession TwoMedia Capacity
mutate TabSession AcceptOld Current

check RenderJobs RenderJobs pass
mutate RenderJobs ByPage Fresh
mutate RenderJobs AfterClose Visible
mutate RenderJobs Parallel Serial
mutate RenderJobs WaitForExport Navigable

check PageArrival PageArrival pass
mutate PageArrival OnWire Displayed
mutate PageArrival TrustPartial Whole
mutate PageArrival RunEarly SafeScript

check Release Release pass
mutate Release StaleTag ExactCommit
mutate Release EarlyPublish Built
mutate Release IgnoreFailure Installed
mutate Release InlineValues Private
mutate Release DefaultFolder SameFolder
mutate Release ResetState Preserved
mutate Release SkipCheck Checked
mutate Release SplitSwitch Whole
mutate Release UncheckedCli OneUpdater
mutate Release BlockFromBoard UpdatingRuns
mutate Release LeaveUpdating UpdatingRuns
mutate Release ExpireLiveLock OneUpdater
mutate Release TrustReusedPid UpdatingRuns
mutate Release LeaveOnChildExit UpdatingRuns
mutate Release RewriteHandoffAt UpdatingRuns
mutate Release SystemdSimple UpdatingRuns

check Rollback Rollback pass
mutate Rollback DropFlat Kept
mutate Rollback SettingsOnly SameHome
mutate Rollback AcceptEmpty Complete
mutate Rollback LeaveStopped Restored

check Transfers Transfers pass
mutate Transfers ClearOnError Kept
mutate Transfers IgnoreBusy Quiet
mutate Transfers LoseOther Kept

check KeptPage KeptPage pass
mutate KeptPage KeepBeforeFiles Whole
mutate KeptPage KeepRefusal Forgotten
mutate KeptPage ReloadTouched Untaken
mutate KeptPage StripHeaders HeadersKept
mutate KeptPage HardcodeHeaders HeadersKept
mutate KeptPage SkipHeaderUpdate HeadersKept
mutate KeptPage IgnoreHandshakeRefusal Forgotten
mutate KeptPage StaleAfterRefusal Forgotten

check Composers Composers pass
mutate Composers CrossChat Separate
mutate Composers RemoteOverwrites Protected
mutate Composers LoseLater Restored

check Pending Pending pass
mutate Pending DropOnReconnect NoLostInk
mutate Pending DropOnWipe NoLostInk
mutate Pending ForgetOnSend NoLostInk
mutate Pending ReapplyAcked Once
mutate Pending SkipClockJump CurrentEpoch
mutate Pending MarkOnSend NoLostInk
mutate Pending ForgetOnRestart Once
mutate Pending ShareClock NoLostInk
mutate Pending SquashOffline NoLostInk
mutate Pending CountPartial Replay
mutate Pending CountRebase Replay
mutate Pending CoverDiscard Replay
mutate Pending ForgetCut Replay
mutate Pending UseExpired Replay
mutate Pending AssumeHeard Replay
mutate Pending Overflow Bounded
mutate Pending FilterOffline Replay
mutate Pending SkipAhead Ordered
mutate Pending Rewind Ordered
mutate Pending TrustPushId Owned
mutate Pending KeepBoth Owned
mutate Pending ShareGrant Owned
mutate Pending FilterUndo Replay
mutate Pending RefuseOwner Owned
mutate Pending ResumeWithoutClock Clocked
mutate Pending RefuseLegacy Clocked

check Room Room pass
mutate Room CheckBeforeWait PageLimit
mutate Room SweepBeforeWait ShownKept
mutate Room GuestBeforeWait GuestCap
mutate Room StaleBatchCap GuestCap
mutate Room WriteAfterClose NoWriteAfterClose
mutate Room TrustStaleVideo VideoKept

bun "$source_dir/boards.ts"
bun "$source_dir/composers.ts"

if [ "${DEEP:-0}" = 1 ]; then
  for config in Claims Members; do
    sed 's/Ids = {1, 2}/Ids = {1, 2, 3}/' "$config.cfg" > "$config-more.cfg"
    check Claims "$config-more" pass
  done
  sed 's/Limit = 2/Limit = 3/;s/Count = 6/Count = 8/' Drafts.cfg > MoreDrafts.cfg
  check Drafts MoreDrafts pass
  for window in 1 3; do
    sed "s/Window = 2/Window = $window/" Revisions.cfg > "Window$window.cfg"
    check Revisions "Window$window" pass
  done
fi
