----------------------------- MODULE Composers -----------------------------
EXTENDS Naturals
\* Two chats on one board. Follow patches race a device holding a retry.
\* Only a request moved out of the field can be returned with later words.
CONSTANTS CrossChat, RemoteOverwrites, LoseLater, DropPending
VARIABLES lane, field, pending, sibling, second
vars == <<lane,field,pending,sibling,second>>
Init == /\ lane = 1 /\ field = "first" /\ pending = FALSE
        /\ sibling = "second" /\ second = FALSE
Switch == /\ lane' = 3-lane /\ UNCHANGED <<field,pending,sibling,second>>
Send == /\ lane = 1 /\ field = "first" /\ ~pending
        /\ field' = "" /\ pending' = TRUE
        /\ sibling' = IF CrossChat THEN "" ELSE sibling
        /\ UNCHANGED <<lane,second>>
SendOther == /\ lane = 2 /\ sibling = "second" /\ ~second
             /\ sibling' = "" /\ second' = TRUE /\ UNCHANGED <<field,pending,lane>>
Later == /\ lane = 1 /\ pending /\ field' = "later"
         /\ UNCHANGED <<lane,pending,sibling,second>>
QuickFail == /\ pending /\ field = ""
             /\ field' = "later"
             /\ pending' = IF DropPending THEN FALSE ELSE pending
             /\ UNCHANGED <<lane,sibling,second>>
Remote == /\ field' = IF pending /\ ~RemoteOverwrites THEN field ELSE "remote"
          /\ UNCHANGED <<pending,lane,sibling,second>>
Confirm == /\ pending /\ pending' = FALSE /\ UNCHANGED <<lane,field,sibling,second>>
ConfirmOther == /\ second /\ second' = FALSE /\ UNCHANGED <<lane,field,sibling,pending>>
Return == /\ pending /\ lane = 1 /\ pending' = FALSE
          /\ field' = IF field = "later" /\ ~LoseLater THEN "both" ELSE "first"
          /\ UNCHANGED <<lane,sibling,second>>
Reload == UNCHANGED vars
Next ==
    \/ Switch \/ Send \/ SendOther \/ Later \/ QuickFail
    \/ Remote \/ Confirm \/ ConfirmOther \/ Return \/ Reload
Spec == Init /\ [][Next]_vars
Protected == pending => field \in {"","later"}
Separate == [][Send => UNCHANGED <<sibling,second>>]_vars
Restored == [][Return /\ field = "later" => field' = "both"]_vars
Kept == [][QuickFail => pending']_vars
=============================================================================
