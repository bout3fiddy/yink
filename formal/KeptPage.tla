----------------------------- MODULE KeptPage -----------------------------
EXTENDS Naturals
\* The app's page and files kept on a device, and the last answers Home drew. The
\* computer may move to a newer build, lose its network or turn the device away.
\* A page asks for files of its own build only. Files of old builds leave the
\* computer, so a kept page is worth nothing unless its files are kept with it.
\* shown: 0 nothing, else the build of the page on screen. "gate" is the pairing page.
CONSTANTS Builds, KeepBeforeFiles, KeepRefusal, ReloadTouched
VARIABLES computer, paired, online, page, files, answers, shown, touched, told
vars == <<computer, paired, online, page, files, answers, shown, touched, told>>
world == <<computer, paired, online>>
Init == /\ computer = 1 /\ paired = TRUE /\ online \in BOOLEAN
        /\ page = 0 /\ files = {} /\ answers = FALSE
        /\ shown = 0 /\ touched = FALSE /\ told = "none"
Upgrade == /\ computer < Builds /\ computer' = computer + 1
           /\ UNCHANGED <<paired, online, page, files, answers, shown, touched, told>>
Unpair == /\ paired /\ paired' = FALSE
          /\ UNCHANGED <<computer, online, page, files, answers, shown, touched, told>>
Network == /\ online' = ~online
           /\ UNCHANGED <<computer, paired, page, files, answers, shown, touched, told>>
\* A kept page is shown without the network. Otherwise the computer gives its own.
Open == /\ shown = 0
        /\ \/ page # 0 /\ shown' = page
           \/ page = 0 /\ online /\ paired /\ shown' = computer
        /\ touched' = FALSE /\ told' = "none"
        /\ UNCHANGED <<world, page, files, answers>>
Leave == /\ shown # 0 /\ shown' = 0 /\ touched' = FALSE /\ told' = "none"
         /\ UNCHANGED <<world, page, files, answers>>
Touch == /\ shown # 0 /\ ~touched /\ touched' = TRUE
         /\ UNCHANGED <<world, page, files, answers, shown, told>>
Answer == /\ shown # 0 /\ online /\ paired /\ told # "refused" /\ answers' = TRUE
          /\ UNCHANGED <<world, page, files, shown, touched, told>>
\* Each opening asks the computer for its page behind the one on screen.
Fetch == /\ shown # 0 /\ online /\ paired /\ computer \notin files
         /\ files' = files \cup {computer}
         /\ page' = IF KeepBeforeFiles THEN computer ELSE page
         /\ UNCHANGED <<world, answers, shown, touched, told>>
\* The page may name a build the computer ran a moment ago, never one it has not run.
Keep == /\ shown # 0 /\ online /\ paired /\ computer \in files /\ page # computer
        /\ page' = computer /\ files' = {page, computer} \ {0}
        /\ told' = IF shown # computer THEN "newer" ELSE told
        /\ UNCHANGED <<world, answers, shown, touched>>
KeepEarly == /\ KeepBeforeFiles /\ shown # 0 /\ online /\ paired /\ page # computer
             /\ page' = computer /\ UNCHANGED <<world, files, answers, shown, touched, told>>
\* The computer's refusal empties the device, whatever the person was doing.
Refused == /\ shown # 0 /\ online /\ ~paired
           /\ page' = IF KeepRefusal THEN page ELSE 0
           /\ files' = IF KeepRefusal THEN files ELSE {}
           /\ answers' = IF KeepRefusal THEN answers ELSE FALSE
           /\ shown' = 0 /\ touched' = FALSE /\ told' = "refused"
           /\ UNCHANGED world
\* A newer page takes the place of one nobody has touched. Words being typed stay.
Reload == /\ told = "newer" /\ shown # 0 /\ (ReloadTouched \/ ~touched)
          /\ shown' = page /\ told' = "none" /\ touched' = FALSE
          /\ UNCHANGED <<world, page, files, answers>>
Next == \/ Upgrade \/ Unpair \/ Network \/ Open \/ Leave \/ Touch \/ Answer
        \/ Fetch \/ Keep \/ KeepEarly \/ Refused \/ Reload
Spec == Init /\ [][Next]_vars /\ WF_vars(Reload) /\ WF_vars(Refused)
\* A kept page can always open a board: its files are here too.
Whole == page # 0 => page \in files
\* Nothing is kept of a build the computer never ran.
Bounded == \A f \in files : f <= computer
Forgotten == told = "refused" => (page = 0 /\ ~answers)
\* Nothing but the person, or a refusal, takes a touched page away.
Untaken == [][(touched /\ shown # 0 /\ shown' # shown) => shown' = 0]_vars
=============================================================================
