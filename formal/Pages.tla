----------------------------- MODULE Pages -----------------------------
EXTENDS Naturals
\* Two devices. One can switch or delete pages while the other is away.
\* A missing remembered page falls back to the newest on reopen. A local
\* deletion chooses its predecessor unless the first page was removed.
CONSTANTS EmptyPad, ShareCursor, TrustGone
VARIABLES pages, pad, phone, away
vars == <<pages,pad,phone,away>>
Init == /\ pages = {1} /\ pad = 1 /\ phone = 1 /\ away = FALSE
Max(s) == CHOOSE i \in s : \A j \in s : j <= i
Min(s) == CHOOSE i \in s : \A j \in s : j >= i
Add == /\ Max(pages) < 4 /\ pad' = Max(pages)+1 /\ pages' = pages \cup {pad'}
       /\ UNCHANGED <<phone,away>>
Turn == /\ pad' \in pages /\ phone' = IF ShareCursor THEN pad' ELSE phone
        /\ UNCHANGED <<pages,away>>
Phone == /\ ~away /\ phone' \in pages /\ UNCHANGED <<pages,pad,away>>
Leave == /\ away' = TRUE /\ UNCHANGED <<pages,pad,phone>>
Open == /\ away /\ away' = FALSE /\ phone' = IF TrustGone \/ phone \in pages THEN phone ELSE Max(pages)
        /\ UNCHANGED <<pages,pad>>
Remove == /\ (pages # {pad} \/ EmptyPad) /\ pages' = pages \ {pad}
          /\ LET before == {i \in pages : i < pad}
             IN pad' = CASE pages' = {} -> 0
                         [] before = {} -> Min(pages')
                         [] OTHER -> Max(before)
          /\ phone' = IF away \/ phone # pad THEN phone ELSE pad'
          /\ UNCHANGED away
Next == Add \/ Turn \/ Phone \/ Leave \/ Open \/ Remove
Spec == Init /\ [][Next]_vars
HasPage == pages # {} /\ pad \in pages
Active == ~away => phone \in pages
Independent == [][Turn => phone' = phone]_vars
=============================================================================
