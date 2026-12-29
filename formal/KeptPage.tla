----------------------------- MODULE KeptPage -----------------------------
EXTENDS Naturals
CONSTANTS Builds, Policies, KeepBeforeFiles, KeepRefusal, ReloadTouched,
          StripHeaders, HardcodeHeaders, SkipHeaderUpdate,
          IgnoreHandshakeRefusal, StaleAfterRefusal,
          AskOnlyOnOpening, LoseUnsent, NoButton, NoTimedLook, RestartStale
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
        /\ away = FALSE /\ asking = FALSE /\ unsent = FALSE /\ pressed = 0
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
StaleKeep == /\ StaleAfterRefusal /\ refused /\ stale_ok /\ page = 0
             /\ page' = 1 /\ files' = {1} /\ kept_headers' = 1 /\ sent_headers' = 1
             /\ stale_ok' = FALSE
             /\ UNCHANGED <<world, answers, shown, shown_headers, touched, told, refused>>
Reload == /\ told = "newer" /\ shown # 0 /\ (ReloadTouched \/ ~touched \/ pressed # 0)
          /\ shown' = page /\ shown_headers' = kept_headers
          /\ told' = "none" /\ touched' = FALSE
          /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers,
                         refused, stale_ok>>
World == \/ Upgrade \/ Tighten \/ Unpair \/ Answer \/ KeepEarly \/ StaleKeep
Connect == /\ Network /\ UNCHANGED <<away, unsent, pressed>>
           /\ asking' = (asking \/ (online' /\ shown # 0 /\ ~AskOnlyOnOpening))
Opened == Open /\ asking' = TRUE /\ away' = FALSE /\ unsent' = FALSE /\ pressed' = 0
Left == Leave /\ asking' = FALSE /\ away' = FALSE /\ unsent' = FALSE /\ pressed' = 0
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
ComeBack == /\ away /\ away' = FALSE /\ touched' \in {touched, FALSE}
            /\ asking' = (asking \/ ~AskOnlyOnOpening)
            /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                           shown_headers, told, refused, stale_ok, unsent, pressed>>
Look == /\ ~AskOnlyOnOpening /\ ~NoTimedLook /\ shown # 0 /\ ~away /\ online /\ ~asking
        /\ asking' = TRUE
        /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                       shown_headers, touched, told, refused, stale_ok, away, unsent, pressed>>
Press == /\ ~NoButton /\ shown # 0 /\ ~away /\ told = "newer" /\ touched /\ pressed = 0
         /\ pressed' = page
         /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                        shown_headers, touched, told, refused, stale_ok, away, asking, unsent>>
Restart == /\ shown # 0 /\ ~away /\ touched /\ pressed = 0 /\ told # "refused"
           /\ pressed' = computer /\ asking' = TRUE
           /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                          shown_headers, touched, told, refused, stale_ok, away, unsent>>
Restarted == /\ pressed # 0 /\ shown # 0 /\ page # 0 /\ ~unsent
             /\ (~asking \/ ~online \/ RestartStale)
             /\ shown' = page /\ shown_headers' = kept_headers
             /\ told' = "none" /\ touched' = FALSE /\ asking' = TRUE /\ pressed' = 0
             /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers,
                            refused, stale_ok, away, unsent>>
Fetched == asking /\ Fetch /\ UNCHANGED visit
Kept == asking /\ Keep /\ asking' = FALSE /\ UNCHANGED <<away, unsent, pressed>>
Same == /\ asking /\ shown # 0 /\ online /\ paired /\ page = computer /\ sent_headers = policy
        /\ asking' = FALSE /\ told' = IF shown # page THEN "newer" ELSE told
        /\ UNCHANGED <<world, page, kept_headers, sent_headers, files, answers, shown,
                       shown_headers, touched, refused, stale_ok, away, unsent, pressed>>
Turned == /\ Reload /\ (pressed <= page \/ ~asking)
          /\ (LoseUnsent \/ ~unsent)
          /\ asking' = TRUE /\ unsent' = FALSE /\ pressed' = 0 /\ UNCHANGED away
Emptied == /\ Refuse /\ asking' = FALSE /\ away' = FALSE /\ unsent' = FALSE
           /\ pressed' = 0
Next == \/ World /\ UNCHANGED visit
        \/ Connect \/ Opened \/ Left \/ Handled \/ Settle \/ PutAway \/ ComeBack
        \/ Fetched \/ Kept \/ Same \/ Turned \/ Emptied \/ Look \/ Press
        \/ Restart \/ Restarted
Spec == /\ Init /\ [][Next]_vars /\ WF_vars(Turned) /\ WF_vars(Emptied)
        /\ WF_vars(Fetched) /\ WF_vars(Kept) /\ WF_vars(Same) /\ WF_vars(Settle)
        /\ WF_vars(Look) /\ WF_vars(Press) /\ WF_vars(Restarted)
Whole == page # 0 => page \in files
Bounded == (\A f \in files : f <= computer) /\ kept_headers <= policy /\ sent_headers <= policy
HeadersKept == /\ (page # 0 => (kept_headers = sent_headers /\ kept_headers > 0))
               /\ (shown # 0 => shown_headers > 0)
Forgotten == (told = "refused" \/ refused) =>
  (page = 0 /\ files = {} /\ kept_headers = 0 /\ ~answers /\ shown = 0)
Untaken == [][(touched /\ pressed = 0 /\ shown # 0 /\ shown' # shown) => shown' = 0]_vars
Fresh == [][(pressed # 0 /\ pressed' = 0 /\ online /\ shown' # 0) => shown' >= pressed]_vars
Unlost == [][(unsent /\ shown # 0 /\ shown' # shown) => shown' = 0]_vars
CaughtUp == /\ <>[](online /\ paired /\ shown # 0 /\ ~touched)
            /\ []<>away /\ []<>~away
            => <>[](shown = computer)
Offered == <>[](online /\ paired /\ shown # 0 /\ ~away) => <>[](shown = computer)
=============================================================================
