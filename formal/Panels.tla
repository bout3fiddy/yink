----------------------------- MODULE Panels -----------------------------
EXTENDS Naturals
\* Two successive sheets on one page, for the same board. Start can answer late
\* or be refused. A sheet can close before its agent joins. The board tells of
\* the most recent start, excluding agents running workflows.
CONSTANTS Overlap, EndRefusal, EarlyEnd
VARIABLES page, requested, accepted, joined, released, refused, ended, wrong
vars == <<page, requested, accepted, joined, released, refused, ended, wrong>>
Sheets == {1, 2}
Init == /\ page = 1 /\ requested = {} /\ accepted = {} /\ joined = {}
        /\ released = {} /\ refused = {} /\ ended = {} /\ wrong = FALSE

\* In Strict Mode cleanup runs once before a start exists. If it consumes
\* the end then, closing the sheet later forgets its outstanding request.
Close == /\ page \in Sheets /\ page' = page + 1
         /\ released' = IF EarlyEnd /\ page \in requested THEN released \cup {page} ELSE released
         /\ UNCHANGED <<requested, accepted, joined, refused, ended, wrong>>

Start == /\ page \in Sheets /\ page \notin requested
         /\ (Overlap \/ requested = released)
         /\ requested' = requested \cup {page}
         /\ UNCHANGED <<page, accepted, joined, released, refused, ended, wrong>>

Reply(i) == /\ i \in requested \ (accepted \cup refused)
            /\ (\/ /\ accepted' = accepted \cup {i} /\ UNCHANGED refused
                \/ /\ refused' = refused \cup {i} /\ UNCHANGED accepted)
            /\ UNCHANGED <<page, requested, joined, released, ended, wrong>>

Join(i) == /\ i \in accepted \ joined
           /\ joined' = joined \cup {i}
           /\ UNCHANGED <<page, requested, accepted, released, refused, ended, wrong>>

Release(i) ==
    /\ page > i /\ i \in (joined \cup refused) \ released
    /\ released' = released \cup {i}
    /\ LET last == IF 2 \in joined THEN 2 ELSE IF 1 \in joined THEN 1 ELSE 0
           stop == i \in joined \/ EndRefusal
       IN /\ ended' = IF stop THEN ended \cup {last} ELSE ended
          /\ wrong' = wrong \/ (stop /\ i # last)
    /\ UNCHANGED <<page, requested, accepted, joined, refused>>

Next == Start \/ Close \/ (\E i \in Sheets : Reply(i) \/ Join(i) \/ Release(i))
Spec == Init /\ [][Next]_vars
OwnEnd == ~wrong /\ ended = (released \cap joined)
=============================================================================
