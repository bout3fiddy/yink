------------------------------- MODULE Gate -------------------------------
EXTENDS Naturals
\* Two independent journey files stand for any two parts of the Linux suite.
\* A verified main base is required to narrow a push. An identical commit can
\* have both a green branch run and a red main run.
CONSTANTS TrustMissing, DropSecond, SkipUI, AcceptBranch, IgnoreFailure, TrustLocal
VARIABLES source, changes, verified, selected, remaining, failed, green, released
vars == <<source, changes, verified, selected, remaining, failed, green, released>>

Journeys == {"a", "b"}
Web == Journeys \cup {"unit", "speed"}
Full == Web \cup {"integration"}
Narrow == source = "branch" /\ (verified \/ TrustMissing)
          /\ changes # {} /\ "unknown" \notin changes
Plan == IF source = "local" THEN {"quick"}
        ELSE IF ~Narrow THEN Full
        ELSE IF "ui" \in changes /\ ~SkipUI THEN Web
        ELSE {"unit"} \cup (changes \cap IF DropSecond THEN {"a"} ELSE Journeys)

Init == /\ source \in {"main", "branch", "manual", "local"}
        /\ changes \in SUBSET (Journeys \cup {"unit", "unknown", "ui"})
        /\ verified \in BOOLEAN
        /\ selected = {} /\ remaining = {} /\ failed = FALSE
        /\ green = FALSE /\ released = FALSE

Schedule == /\ selected = {}
            /\ selected' = Plan /\ remaining' = Plan
            /\ UNCHANGED <<source, changes, verified, failed, green, released>>

Finish == /\ remaining # {}
          /\ \E job \in remaining : remaining' = remaining \ {job}
          /\ failed' \in {TRUE, failed}
          /\ UNCHANGED <<source, changes, verified, selected, green, released>>

Pass == /\ selected # {} /\ remaining = {} /\ (~failed \/ IgnoreFailure)
        /\ (source # "local" \/ TrustLocal)
        /\ green' = TRUE
        /\ UNCHANGED <<source, changes, verified, selected, remaining, failed, released>>

Release == /\ green /\ (source = "main" \/ AcceptBranch)
           /\ released' = TRUE
           /\ UNCHANGED <<source, changes, verified, selected, remaining, failed, green>>

Next == Schedule \/ Finish \/ Pass \/ Release \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

Conservative == selected # {} /\ selected # Full /\ source # "local" =>
                source = "branch" /\ verified /\ changes # {} /\ "unknown" \notin changes
Covered == selected # {} /\ source # "local" =>
           "unit" \in selected /\ (changes \cap Journeys) \subseteq selected
AllScreens == selected # {} /\ "ui" \in changes /\ source # "local" => Web \subseteq selected
Preliminary == source = "local" => ~green
Complete == green => selected # {} /\ remaining = {} /\ ~failed
MainOnly == released => source = "main" /\ selected = Full /\ green
=============================================================================
