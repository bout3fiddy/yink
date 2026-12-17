------------------------------ MODULE Slots ------------------------------
\* One board's connections, in Max places: the owner's pages and the guests'.
\* Guests together leave the owner Kept places, so the owner can always open it.
EXTENDS Naturals
CONSTANTS GuestsFill
VARIABLES owner, guests
vars == <<owner, guests>>
Max == 4
Kept == 1
Init == owner = 0 /\ guests = 0
OwnerOpen == /\ owner + guests < Max /\ owner' = owner + 1 /\ UNCHANGED guests
GuestOpen == /\ owner + guests < Max /\ (GuestsFill \/ guests < Max - Kept)
             /\ guests' = guests + 1 /\ UNCHANGED owner
OwnerClose == /\ owner > 0 /\ owner' = owner - 1 /\ UNCHANGED guests
GuestClose == /\ guests > 0 /\ guests' = guests - 1 /\ UNCHANGED owner
Next == OwnerOpen \/ GuestOpen \/ OwnerClose \/ GuestClose
Spec == Init /\ [][Next]_vars
Bounded == owner + guests <= Max
OwnerRoom == guests <= Max - Kept
=============================================================================
