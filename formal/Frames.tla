------------------------------ MODULE Frames ------------------------------
\* Ordered parts admitted by Rtc. Two lanes can both hold a nearly full frame.
\* Four maximum pieces leave nine bytes. A ping can arrive between any two.
\* Before Board opens, bound Live parts on the wire, including unfinished frames.
EXTENDS Naturals
CONSTANTS MixLanes, DropOnPing, AllowOverflow, FakePing, FreePing
VARIABLES held, early, effect, emitted
vars == <<held, early, effect, emitted>>
Last == 65541
Piece == 16383
MaxEarly == 32
Ready == MaxEarly + 1
Init == /\ held = <<0, 0>> /\ effect = "None" /\ emitted = 0 /\ early = 0
Active(i) == effect # "Stop" /\ (i = 2 \/ early = Ready)
Taken == IF early = Ready THEN Ready ELSE early + 1

Reject == /\ effect' = "Stop" /\ emitted' = 0 /\ UNCHANGED <<early, held>>
Stop == /\ effect # "Stop" /\ Reject
Stopped == /\ effect = "Stop" /\ UNCHANGED vars
Open == /\ early # Ready /\ effect # "Stop" /\ early' = Ready
        /\ effect' = "Open" /\ emitted' = 0 /\ UNCHANGED held
More(i) ==
    /\ Active(i)
    /\ IF held[i] + Piece > Last \/ early = MaxEarly THEN Reject
       ELSE /\ held' = [held EXCEPT ![IF MixLanes THEN 3-i ELSE i] = @ + Piece]
            /\ effect' = "Hold" /\ emitted' = 0 /\ early' = Taken
End(i, size) ==
    LET total == held[i] + size IN
    IF (total < 5 /\ ~FakePing) \/ (total > Last /\ ~AllowOverflow) \/ early = MaxEarly
    THEN Reject
    ELSE /\ held' = [held EXCEPT ![i] = 0] /\ effect' = "Frame"
         /\ emitted' = total /\ early' = Taken
Final(i) == Active(i) /\ End(i, 9)
Long(i) == Active(i) /\ End(i, 10)
Short(i) == Active(i) /\ End(i, 1)
Ping(i) ==
    /\ Active(i)
    /\ IF early = MaxEarly /\ ~FreePing THEN Reject
       ELSE /\ held' = IF DropOnPing THEN [held EXCEPT ![i] = 0] ELSE held
            /\ effect' = "Ping" /\ emitted' = 1 /\ early' = Taken
Close(i) == /\ Active(i) /\ held' = [held EXCEPT ![i] = 0]
            /\ effect' = "Clear" /\ emitted' = 0 /\ UNCHANGED early
Next == Stop \/ Stopped \/ Open \/ (\E i \in 1..2: More(i) \/ Final(i) \/ Long(i) \/
                                                    Short(i) \/ Ping(i) \/ Close(i))
Spec == Init /\ [][Next]_vars

Bounded == emitted <= Last
Whole == effect = "Frame" => emitted >= 5
Alive == [][effect' = "Ping" => held' = held]_vars
Independent == [][\A i \in 1..2: (More(i) /\ effect' = "Hold") =>
                                 held'[3-i] = held[3-i]]_vars
Limited == [][early = MaxEarly => effect' \in {"Open", "Stop", "Clear"}]_vars
============================================================================
