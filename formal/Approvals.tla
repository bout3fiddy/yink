----------------------------- MODULE Approvals -----------------------------
EXTENDS Naturals
\* One guest draft, two possible edits. The live room owns pending drafts.
\* A saved event owns its approval fingerprint, request key and receipt.
CONSTANTS SplitWrite, MintAgain, IgnoreEdit
VARIABLES draft, writing, saved, requests, receipt, answer, retry
vars == <<draft,writing,saved,requests,receipt,answer,retry>>
Init == /\ draft = "pending" /\ writing = 0 /\ saved = 0 /\ requests = 0
        /\ receipt = 0 /\ answer = 0 /\ retry = 0
Begin == /\ draft = "pending" /\ writing = 0 /\ writing' \in {1,2}
         /\ UNCHANGED <<draft,saved,requests,receipt,answer,retry>>
Refuse == /\ writing # 0 /\ writing' = 0
          /\ UNCHANGED <<draft,saved,requests,receipt,answer,retry>>
Commit == /\ writing # 0 /\ requests' = 1 /\ saved' = writing /\ writing' = 0
          /\ receipt' = IF SplitWrite THEN 0 ELSE 1
          /\ draft' = "accepted" /\ UNCHANGED <<answer,retry>>
Dismiss == /\ draft = "pending" /\ writing = 0 /\ draft' = "dismissed"
           /\ UNCHANGED <<writing,saved,requests,receipt,answer,retry>>
\* Crashes include a commit followed by a lost HTTP response.
Restart == /\ writing' = 0 /\ draft' = "gone" /\ answer' = 0 /\ retry' = 0
           /\ UNCHANGED <<saved,requests,receipt>>
Read(edit) ==
    /\ writing = 0 /\ retry' = edit
    /\ answer' = IF receipt = 1 /\ (edit = saved \/ IgnoreEdit) THEN receipt ELSE 0
    /\ requests' = IF MintAgain /\ answer' # 0 THEN 2 ELSE requests
    /\ UNCHANGED <<draft,writing,saved,receipt>>
Retire == /\ saved # 0 /\ saved' = 0 /\ receipt' = 0 /\ draft' = "gone"
          /\ answer' = 0 /\ retry' = 0 /\ UNCHANGED <<writing,requests>>
Next == Begin \/ Refuse \/ Commit \/ Dismiss \/ Restart \/ Retire \/ \E i \in {1,2}: Read(i)
Spec == Init /\ [][Next]_vars /\ WF_vars(Commit \/ Refuse)
Atomic == /\ (saved # 0) = (receipt = 1) /\ (saved # 0 => requests > 0)
          /\ (draft = "accepted" => saved # 0)
Once == requests <= 1
Exact == answer # 0 => retry = saved /\ answer = receipt
Replays == [][(saved # 0 /\ retry' = saved /\ saved' = saved) => answer' = receipt]_vars
Settles == (writing # 0) ~> (writing = 0)
=============================================================================
