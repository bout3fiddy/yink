----------------------------- MODULE Chat -----------------------------
EXTENDS Naturals
\* The initial Send already saved its pending payload locally. A request
\* either misses the host, commits but loses its reply, or returns a receipt.
CONSTANTS Rekey, WipeField, EchoBoth, ReadOnPoll, Remount
VARIABLES local, host, items, count, field, read, checked, visible, row, replies, unread, home
vars == <<local, host, items, count, field, read, checked, visible, row, replies, unread, home>>
Visible(l,i) == IF l = "none" THEN IF i = "empty" THEN 0 ELSE 1
                ELSE IF EchoBoth /\ i # "empty" THEN 2 ELSE 1
Display ==
    /\ visible' = Visible(local',items')
    /\ row' = IF visible' = 0 THEN "none"
              ELSE IF Remount /\ items' # "empty" THEN "event" ELSE "request"
    /\ replies' = IF items' \in {"answered","reviewed"} THEN 1 ELSE 0
    /\ unread' = (items' = "answered" /\ ~read')
    /\ home' = CASE host' = "empty" -> "none"
                  [] host' = "queued" -> "working"
                  [] OTHER -> IF checked' THEN "done" ELSE "check"
Init == /\ local = "flight" /\ host = "empty" /\ items = "empty" /\ count = 0
        /\ field = "" /\ read = FALSE /\ checked = FALSE
        /\ visible = 1 /\ row = "request" /\ replies = 0 /\ unread = FALSE /\ home = "none"
Commit ==
    /\ local = "flight" /\ local' = "saved"
    /\ host' = IF host = "empty" THEN "queued" ELSE host
    /\ count' = IF host = "empty" \/ Rekey THEN count+1 ELSE count
    /\ UNCHANGED <<items,field,read,checked>> /\ Display
Lose == /\ local \in {"flight","saved"} /\ local' = "doubt"
        /\ UNCHANGED <<host,count,items,field,read,checked>> /\ Display
Retry == /\ local = "doubt" /\ local' = "flight"
         /\ UNCHANGED <<host,count,items,field,read,checked>> /\ Display
Confirm == /\ local = "saved" /\ local' = "receipt"
           /\ field' = IF WipeField THEN "" ELSE field
           /\ UNCHANGED <<host,count,items,read,checked>> /\ Display
Refuse == /\ host = "empty" /\ local = "flight" /\ local' = "none"
          /\ field' = IF field = "" THEN "one" ELSE "both"
          /\ UNCHANGED <<host,count,items,read,checked>> /\ Display
Type == /\ local = "doubt" /\ field = "" /\ field' = "two"
        /\ UNCHANGED <<host,count,items,local,read,checked>> /\ Display
Restart == UNCHANGED vars
Reload == /\ local' = IF local \in {"flight","saved","doubt"} THEN "doubt" ELSE "none"
          /\ items' = "empty" /\ UNCHANGED <<host,count,field,read,checked>> /\ Display
Answer == /\ host = "queued" /\ host' = "answered"
          /\ UNCHANGED <<items,count,local,field,read,checked>> /\ Display
Poll == /\ items' = IF checked THEN "reviewed" ELSE host
        /\ local' = IF host # "empty" /\ local \in {"doubt","receipt"} THEN "none" ELSE local
        /\ read' = (read \/ (ReadOnPoll /\ host = "answered"))
        /\ UNCHANGED <<host,count,field,checked>> /\ Display
Open == /\ items \in {"answered","reviewed"} /\ read' = TRUE
        /\ UNCHANGED <<items,host,count,local,field,checked>> /\ Display
Check == /\ host = "answered" /\ checked' = ~checked
         /\ UNCHANGED <<items,host,count,local,field,read>> /\ Display
Next == Commit \/ Lose \/ Retry \/ Confirm \/ Refuse \/ Type \/ Restart
        \/ Reload \/ Answer \/ Poll \/ Open \/ Check
Spec == Init /\ [][Next]_vars /\ WF_vars(Poll)
Once == count <= 1 /\ visible <= 1 /\ replies <= visible
Recoverable == host # "empty" \/ local # "none" \/ field \in {"one","both"}
Tracked == (home = "done") = checked /\ (unread => replies = 1)
LaterWords == [][field = "two" => field' \in {"two","both"}]_vars
ReadRequiresView == [][(~read /\ read') => replies = 1]_vars
SameRow == [][(visible = 1 /\ visible' = 1) => row' = row]_vars
Reappears == (host = "answered") ~> (replies = 1)
=============================================================================
