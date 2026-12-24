----------------------------- MODULE KeptPage -----------------------------
EXTENDS Naturals
\* The app's page, its response headers and files kept on a device, and the last
\* answers Home drew. The computer may move to a newer build, tighten its page
\* headers, lose its network or turn the device away (directly or through the
\* handshake server). A page asks for files of its own build only. Files of old
\* builds leave the computer, so a kept page is worth nothing unless its files
\* are kept with it. A kept page must keep the headers the computer sent, as
\* sent, and a refusal from the computer empties every cache on the device.
\* An open page is put away and come back to for days. Coming back, it asks the
\* computer again, and what it was told while a hand was on it still stands.
\* shown: 0 nothing, else the build of the page on screen.
\* asking: the page has asked the computer for its own and has no answer yet.
\* unsent: the page holds work the computer has not got.
\* pressed: the person pressed Update, which a page they are using shows once told of a newer one.
CONSTANTS Builds, Policies, KeepBeforeFiles, KeepRefusal, ReloadTouched,
          StripHeaders, HardcodeHeaders, SkipHeaderUpdate,
          IgnoreHandshakeRefusal, StaleAfterRefusal,
          AskOnlyOnOpening, LoseUnsent, NoButton, NoTimedLook
VARIABLES computer, policy, paired, online, page, kept_headers, sent_headers,
          files, answers, shown, shown_headers, touched, told, refused, stale_ok,
          away, asking, unsent, pressed
vars == <<computer, policy, paired, online, page, kept_headers, sent_headers,
          files, answers, shown, shown_headers, touched, told, refused, stale_ok,
          away, asking, unsent, pressed>>
visit == <<away, asking, unsent, pressed>>
world == <<computer, policy, paired, online>>
Init == /\ computer = 1 /\ policy = 1 /\ paired = TRUE /\ online \in BOOLEAN
        /\ page = 0 /\ kept_headers = 0 /\ sent_headers = 0
        /\ files = {} /\ answers = FALSE
        /\ shown = 0 /\ shown_headers = 0 /\ touched = FALSE /\ told = "none"
        /\ refused = FALSE /\ stale_ok = FALSE
        /\ away = FALSE /\ asking = FALSE /\ unsent = FALSE /\ pressed = FALSE
Upgrade == /\ computer < Builds /\ computer' = computer + 1
           /\ UNCHANGED <<policy, paired, online, page, kept_headers, sent_headers,
                          files, answers, shown, shown_headers, touched, told,
                          refused, stale_ok>>
Tighten == /\ policy < Policies /\ policy' = policy + 1
           /\ UNCHANGED <<computer, paired, online, page, kept_headers, sent_headers,
                          files, answers, shown, shown_headers, touched, told,
                          refused, stale_ok>>
Unpair == /\ paired /\ paired' = FALSE
          /\ UNCHANGED <<computer, policy, online, page, kept_headers, sent_headers,
                         files, answers, shown, shown_headers, touched, told,
                         refused, stale_ok>>
Network == /\ online' = ~online
           /\ UNCHANGED <<computer, policy, paired, page, kept_headers, sent_headers,
                          files, answers, shown, shown_headers, touched, told,
                          refused, stale_ok>>
\* A kept page is shown without the network, carrying the headers kept with it.
\* Otherwise the computer gives its own page and headers.
Open == /\ shown = 0
        /\ \/ page # 0 /\ shown' = page /\ shown_headers' = kept_headers
           \/ page = 0 /\ online /\ paired /\ shown' = computer /\ shown_headers' = policy
        /\ touched' = FALSE /\ told' = "none"
        /\ stale_ok' = (stale_ok \/ (online /\ paired))
        /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, refused>>
Leave == /\ shown # 0 /\ shown' = 0 /\ shown_headers' = 0
         /\ touched' = FALSE /\ told' = "none"
         /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers,
                        refused, stale_ok>>
Touch == /\ shown # 0 /\ ~touched /\ touched' = TRUE
         /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers,
                        shown, shown_headers, told, refused, stale_ok>>
Answer == /\ shown # 0 /\ online /\ paired /\ ~refused /\ told # "refused"
          /\ answers' = TRUE
          /\ UNCHANGED <<world, page, kept_headers, sent_headers, files,
                         shown, shown_headers, touched, told, refused, stale_ok>>
\* Each opening asks the computer for its page behind the one on screen.
Fetch == /\ shown # 0 /\ online /\ paired /\ computer \notin files
         /\ files' = files \cup {computer}
         /\ page' = IF KeepBeforeFiles THEN computer ELSE page
         /\ kept_headers' = IF KeepBeforeFiles THEN policy ELSE kept_headers
         /\ sent_headers' = IF KeepBeforeFiles THEN policy ELSE sent_headers
         /\ stale_ok' = TRUE
         /\ UNCHANGED <<world, answers, shown, shown_headers, touched, told, refused>>
KeptPolicy(p) ==
  IF StripHeaders THEN 0
  ELSE IF HardcodeHeaders THEN 1
  ELSE IF SkipHeaderUpdate /\ page = computer THEN kept_headers
  ELSE p
\* The page keeps the headers the computer sent, even when only headers changed.
Keep == /\ shown # 0 /\ online /\ paired /\ computer \in files
        /\ (page # computer \/ sent_headers # policy)
        /\ page' = computer /\ files' = {page, computer} \ {0}
        /\ sent_headers' = policy /\ kept_headers' = KeptPolicy(policy)
        /\ told' = IF shown # computer THEN "newer" ELSE told
        /\ UNCHANGED <<world, answers, shown, shown_headers, touched, refused, stale_ok>>
KeepEarly == /\ KeepBeforeFiles /\ shown # 0 /\ online /\ paired /\ page # computer
             /\ page' = computer /\ sent_headers' = policy /\ kept_headers' = policy
             /\ UNCHANGED <<world, files, answers, shown, shown_headers, touched,
                            told, refused, stale_ok>>
\* A refusal, directly or by the handshake server, empties every cache on the device.
Refused(kind) ==
  /\ shown # 0 /\ online /\ ~paired
  /\ refused' = TRUE
  /\ IF KeepRefusal \/ (IgnoreHandshakeRefusal /\ kind = "handshake")
     THEN /\ told' = IF KeepRefusal THEN "refused" ELSE told
          /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers,
                         shown, shown_headers, touched, stale_ok>>
     ELSE /\ page' = 0 /\ kept_headers' = 0 /\ sent_headers' = 0
          /\ files' = {} /\ answers' = FALSE
          /\ shown' = 0 /\ shown_headers' = 0 /\ touched' = FALSE /\ told' = "refused"
          /\ UNCHANGED <<world, stale_ok>>
Refuse == \E kind \in {"mac", "handshake"} : Refused(kind)
\* An older in-flight reply that arrives after a refusal must not repopulate the cache.
StaleKeep == /\ StaleAfterRefusal /\ refused /\ stale_ok /\ page = 0
             /\ page' = 1 /\ files' = {1} /\ kept_headers' = 1 /\ sent_headers' = 1
             /\ stale_ok' = FALSE
             /\ UNCHANGED <<world, answers, shown, shown_headers, touched, told, refused>>
\* A newer page takes the place of one nobody has touched, or whose Update was pressed.
\* Words being typed stay.
Reload == /\ told = "newer" /\ shown # 0 /\ (ReloadTouched \/ ~touched \/ pressed)
          /\ shown' = page /\ shown_headers' = kept_headers
          /\ told' = "none" /\ touched' = FALSE
          /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers,
                         refused, stale_ok>>
World == \/ Upgrade \/ Tighten \/ Unpair \/ Answer \/ KeepEarly \/ StaleKeep
\* A line found again asks too: the computer may have started again as another build.
Connect == /\ Network /\ UNCHANGED <<away, unsent, pressed>>
           /\ asking' = (asking \/ (online' /\ shown # 0 /\ ~AskOnlyOnOpening))
Opened == Open /\ asking' = TRUE /\ away' = FALSE /\ unsent' = FALSE /\ pressed' = FALSE
Left == Leave /\ asking' = FALSE /\ away' = FALSE /\ unsent' = FALSE /\ pressed' = FALSE
\* A hand may leave behind something the computer has not got: a stroke, a recording.
Handled == ~away /\ Touch /\ unsent' \in {unsent, TRUE}
           /\ UNCHANGED <<away, asking, pressed>>
Settle == /\ unsent /\ online /\ unsent' = FALSE
          /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                         shown_headers, touched, told, refused, stale_ok, away, asking,
                         pressed>>
PutAway == /\ shown # 0 /\ ~away /\ away' = TRUE
           /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                          shown_headers, touched, told, refused, stale_ok, asking, unsent,
                          pressed>>
\* Come back to after a while, the page is one nobody has touched. After a moment it is not.
ComeBack == /\ away /\ away' = FALSE /\ touched' \in {touched, FALSE}
            /\ asking' = (asking \/ ~AskOnlyOnOpening)
            /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                           shown_headers, told, refused, stale_ok, unsent, pressed>>
\* A page on screen asks every so often, for a computer that changed without a line lost.
Look == /\ ~AskOnlyOnOpening /\ ~NoTimedLook /\ shown # 0 /\ ~away /\ online /\ ~asking
        /\ asking' = TRUE
        /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                       shown_headers, touched, told, refused, stale_ok, away, unsent, pressed>>
\* Update shows on a page told of a newer one that a hand keeps, and is the person's to press.
Press == /\ ~NoButton /\ shown # 0 /\ ~away /\ told = "newer" /\ touched /\ ~pressed
         /\ pressed' = TRUE
         /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                        shown_headers, touched, told, refused, stale_ok, away, asking, unsent>>
Fetched == asking /\ Fetch /\ UNCHANGED visit
Kept == asking /\ Keep /\ asking' = FALSE /\ UNCHANGED <<away, unsent, pressed>>
\* The computer's page is the one kept here: the page on screen is held against it.
Same == /\ asking /\ shown # 0 /\ online /\ paired /\ page = computer /\ sent_headers = policy
        /\ asking' = FALSE /\ told' = IF shown # page THEN "newer" ELSE told
        /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                       shown_headers, touched, refused, stale_ok, away, unsent, pressed>>
Turned == /\ Reload /\ (LoseUnsent \/ ~unsent)
          /\ asking' = TRUE /\ unsent' = FALSE /\ pressed' = FALSE /\ UNCHANGED away
Emptied == /\ Refuse /\ asking' = FALSE /\ away' = FALSE /\ unsent' = FALSE
           /\ pressed' = FALSE
Next == \/ World /\ UNCHANGED visit
        \/ Connect \/ Opened \/ Left \/ Handled \/ Settle \/ PutAway \/ ComeBack
        \/ Fetched \/ Kept \/ Same \/ Turned \/ Emptied \/ Look \/ Press
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(Turned) /\ WF_vars(Emptied)
        /\ WF_vars(Fetched) /\ WF_vars(Kept) /\ WF_vars(Same) /\ WF_vars(Settle)
        /\ WF_vars(Look) /\ WF_vars(Press)
\* A kept page can always open a board: its files are here too.
Whole == page # 0 => page \in files
\* Nothing is kept of a build or header policy the computer never sent.
Bounded == (\A f \in files : f <= computer) /\ kept_headers <= policy /\ sent_headers <= policy
\* A kept page keeps the exact headers the computer sent; a shown page never lacks them.
HeadersKept == /\ (page # 0 => (kept_headers = sent_headers /\ kept_headers > 0))
               /\ (shown # 0 => shown_headers > 0)
\* A refusal empties every cache on the device and keeps nothing after.
Forgotten == (told = "refused" \/ refused) =>
  (page = 0 /\ files = {} /\ kept_headers = 0 /\ ~answers /\ shown = 0)
\* Nothing but the person, or a refusal, takes a touched page away.
Untaken == [][(touched /\ ~pressed /\ shown # 0 /\ shown' # shown) => shown' = 0]_vars
\* Nor is one that holds what the computer has not got.
Unlost == [][(unsent /\ shown # 0 /\ shown' # shown) => shown' = 0]_vars
\* A page put away and come back to, never closed, ends as the newest build.
CaughtUp == /\ <>[](online /\ paired /\ shown # 0 /\ ~touched)
            /\ []<>away /\ []<>~away
            => <>[](shown = computer)
\* Nor need it be closed or put away: a person who presses Update when it shows has the newest.
Offered == <>[](online /\ paired /\ shown # 0 /\ ~away) => <>[](shown = computer)
=============================================================================
