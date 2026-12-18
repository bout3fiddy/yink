----------------------------- MODULE PageFolders -----------------------------
\* A board's pages in folders, one level deep, on two devices that write from what
\* they last saw. The folder list is one record, written whole; each page's folder is
\* on the page's own record. A device deletes a folder and files at the top the pages
\* it saw in it, while another moves a page into that folder. What a screen shows is
\* derived from both: a page naming a folder no longer listed stands at the top.
\* Deleting a folder never deletes a page.
EXTENDS FiniteSets
CONSTANTS DeleteCascade, TrustMeta
Pages == {"p1", "p2"}
Folders == {"f1", "f2"}
Devices == {"pad", "phone"}
None == "top"
VARIABLES pages, listed, filed, seen
vars == <<pages, listed, filed, seen>>

Init == /\ pages = Pages
        /\ listed = {}
        /\ filed = [p \in Pages |-> None]
        /\ seen = [d \in Devices |-> [listed |-> {}, filed |-> [p \in Pages |-> None]]]

Shown(p) == IF TrustMeta \/ filed[p] \in listed THEN filed[p] ELSE None

Sync(d) == /\ seen' = [seen EXCEPT ![d] = [listed |-> listed, filed |-> filed]]
           /\ UNCHANGED <<pages, listed, filed>>

Create(d, f) == /\ f \notin seen[d].listed
                /\ listed' = seen[d].listed \cup {f}
                /\ UNCHANGED <<pages, filed, seen>>

Delete(d, f) ==
    LET inside == {p \in pages : seen[d].filed[p] = f}
    IN /\ f \in seen[d].listed
       /\ listed' = seen[d].listed \ {f}
       /\ filed' = [p \in Pages |-> IF p \in inside THEN None ELSE filed[p]]
       /\ pages' = IF DeleteCascade THEN pages \ inside ELSE pages
       /\ UNCHANGED seen

Move(d, p, f) == /\ p \in pages
                 /\ f \in seen[d].listed \cup {None}
                 /\ filed' = [filed EXCEPT ![p] = f]
                 /\ UNCHANGED <<pages, listed, seen>>

Next == \E d \in Devices :
          \/ Sync(d)
          \/ \E f \in Folders : Create(d, f) \/ Delete(d, f)
          \/ \E p \in Pages, f \in Folders \cup {None} : Move(d, p, f)
Spec == Init /\ [][Next]_vars

TypeOK == /\ pages \subseteq Pages /\ listed \subseteq Folders
          /\ filed \in [Pages -> Folders \cup {None}]
\* No folder change takes a page away.
PagesKept == pages = Pages
\* Every page is shown once, in a listed folder or at the top.
ShownListed == \A p \in pages : Shown(p) \in listed \cup {None}
==============================================================================
