----------------------------- MODULE Revisions -----------------------------
EXTENDS Naturals, Sequences
CONSTANTS Count, Window, AckEarly, RetryExpired, IgnoreRoom, SplitCommit
ASSUME /\ Window >= 1 /\ Count > Window
Ids == 1..Count
VARIABLES base, room, journal, head, replies, expired
vars == <<base, room, journal, head, replies, expired>>
Init ==
  /\ base = [i \in Ids |-> 0]
  /\ room = <<>> /\ journal = <<>> /\ head = 1
  /\ replies = [i \in Ids |-> 0] /\ expired = {}
Oldest == head - Len(journal)
Retained == {journal[k] : k \in DOMAIN journal}
NextJournal(i) == Append(IF Len(journal) = Window THEN Tail(journal) ELSE journal, i)

Read(i) ==
  /\ base[i] = 0 /\ base' = [base EXCEPT ![i] = head]
  /\ UNCHANGED <<room, journal, head, replies, expired>>
Replay(i) ==
  /\ i \in Retained
  /\ LET pos == CHOOSE k \in DOMAIN journal : journal[k] = i
     IN replies' = [replies EXCEPT ![i] = Oldest + pos - 1]
  /\ UNCHANGED <<base, room, journal, head, replies, expired>>
Expire(i) ==
  /\ i \notin Retained /\ base[i] > 0 /\ base[i] < Oldest
  /\ expired' = expired \cup {i}
  /\ UNCHANGED <<base, room, journal, head, replies>>

Write(i) ==
  /\ i \notin Retained /\ base[i] > 0 /\ (RetryExpired \/ base[i] >= Oldest)
  /\ \/ /\ room' = Append(room, i) /\ journal' = NextJournal(i) /\ head' = head + 1
        /\ (replies' = [replies EXCEPT ![i] = head] \/ UNCHANGED replies)
     \/ /\ UNCHANGED <<room, journal, head>>
        /\ replies' = IF AckEarly THEN [replies EXCEPT ![i] = head] ELSE replies
     \/ /\ SplitCommit /\ replies' = [replies EXCEPT ![i] = head]
        /\ \/ /\ room' = Append(room, i) /\ UNCHANGED <<journal, head>>
           \/ /\ journal' = NextJournal(i) /\ head' = head + 1 /\ UNCHANGED room
  /\ UNCHANGED <<base, expired>>

Import(i) ==
  /\ i \notin Retained /\ base[i] > 0 /\ base[i] >= Oldest
  /\ room' = Append(room, i)
  /\ IF IgnoreRoom
     THEN UNCHANGED <<journal, head>>
     ELSE /\ journal' = NextJournal(i) /\ head' = head + 1
  /\ UNCHANGED <<base, replies, expired>>

Next == \E i \in Ids : Read(i) \/ Replay(i) \/ Expire(i) \/ Write(i) \/ Import(i)
Spec == Init /\ [][Next]_vars

Durable == \A i \in Ids : replies[i] # 0 =>
              /\ replies[i] < head
              /\ replies[i] <= Len(room) /\ room[replies[i]] = i
              /\ (replies[i] >= Oldest => journal[replies[i] - Oldest + 1] = i)
Once == \A j, k \in DOMAIN room : j # k => room[j] # room[k]
Settled == /\ Len(room) = head - 1
           /\ Len(journal) <= Window
           /\ journal = SubSeq(room, Oldest, head - 1)
NoReturn == /\ \A k \in DOMAIN room : base[room[k]] > 0 /\ k <= base[room[k]] + Window
            /\ expired \cap Retained = {}
ReplayStable == [][\A i \in Ids : replies[i] # 0 => replies'[i] = replies[i]]_vars
=============================================================================
