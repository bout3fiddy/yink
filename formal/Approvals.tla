----------------------------- MODULE Approvals -----------------------------
EXTENDS Naturals
\* One guest draft, two possible edits. The live room owns pending drafts.
\* A saved event owns its approval fingerprint, request key and receipt.
CONSTANTS SplitWrite, MintAgain, IgnoreEdit, LateDecision
VARIABLES draft, writing, saved, requests, receipt, answer, retry, allowed
vars == <<draft,writing,saved,requests,receipt,answer,retry,allowed>>
Init == /\ allowed = TRUE /\ draft = "pending" /\ writing = 0 /\ saved = 0 /\ requests = 0
        /\ receipt = 0 /\ answer = 0 /\ retry = 0
Begin == /\ allowed /\ draft = "pending" /\ writing = 0 /\ writing' \in {1,2}
         /\ UNCHANGED <<draft,saved,requests,receipt,answer,retry>>
Refuse == /\ writing # 0 /\ writing' = 0
          /\ UNCHANGED <<draft,saved,requests,receipt,answer,retry>>
Commit == /\ (allowed \/ LateDecision) /\ writing # 0 /\ requests' = 1 /\ saved' = writing /\ writing' = 0
          /\ receipt' = IF SplitWrite THEN 0 ELSE 1
          /\ draft' = "accepted" /\ UNCHANGED <<answer,retry>>
Dismiss == /\ allowed /\ draft = "pending" /\ writing = 0 /\ draft' = "dismissed"
           /\ UNCHANGED <<writing,saved,requests,receipt,answer,retry>>
\* Crashes include a commit followed by a lost HTTP response.
Restart == /\ writing' = 0 /\ draft' = "gone" /\ answer' = 0 /\ retry' = 0
           /\ UNCHANGED <<saved,requests,receipt>>
Read(edit) ==
    /\ allowed /\ writing = 0 /\ retry' = edit
    /\ answer' = IF receipt = 1 /\ (edit = saved \/ IgnoreEdit) THEN receipt ELSE 0
    /\ requests' = IF MintAgain /\ answer' # 0 THEN 2 ELSE requests
    /\ UNCHANGED <<draft,writing,saved,receipt>>
Retire == /\ saved # 0 /\ saved' = 0 /\ receipt' = 0 /\ draft' = "gone"
          /\ answer' = 0 /\ retry' = 0 /\ UNCHANGED <<writing,requests>>
Revoke == /\ allowed /\ allowed' = FALSE /\ answer' = 0 /\ retry' = 0
          /\ UNCHANGED <<draft,writing,saved,requests,receipt>>
Next == Revoke \/ (UNCHANGED allowed /\
         (Begin \/ Refuse \/ Commit \/ Dismiss \/ Restart \/ Retire \/ \E i \in {1,2}: Read(i)))
Spec == Init /\ [][Next]_vars /\ WF_vars(UNCHANGED allowed /\ (Commit \/ Refuse))
Atomic == /\ (saved # 0) = (receipt = 1) /\ (saved # 0 => requests > 0)
          /\ (draft = "accepted" => saved # 0)
Once == requests <= 1
Authorized == [][~allowed => requests' = requests /\ answer' = 0]_vars
Exact == answer # 0 => retry = saved /\ answer = receipt
Replays == [][(saved # 0 /\ retry' = saved /\ saved' = saved) => answer' = receipt]_vars
Settles == (writing # 0) ~> (writing = 0)
=============================================================================
