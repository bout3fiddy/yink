----------------------------- MODULE Revisions -----------------------------
EXTENDS Naturals, Sequences
\* Serialized append-only revisions, one unique record per request. Each edit or
\* Undo commits its room records, its journal entry and its sequence head in one
\* atomic transaction, with no pending intent and no recovery phase. A fault
\* before commit changes nothing and answers nothing; a crash after commit may
\* lose the reply, which a retry recovers from the bounded journal. One-time
\* Import settles a 1.13.0 journal left pending against the room's evidence.
CONSTANTS Count, Window, AckEarly, RetryExpired, IgnoreRoom, SplitCommit
ASSUME /\ Window >= 1 /\ Count > Window
Ids == 1..Count
VARIABLES base, room, journal, head, replies, expired
vars == <<base, room, journal, head, replies, expired>>
\* room is the durable sequence of record ids. journal is a bounded suffix.
\* base is captured once per client request. replies holds acknowledged
\* revision numbers, including those whose journal entries have rolled off.
Init ==
  /\ base = [i \in Ids |-> 0]
  /\ room = <<>> /\ journal = <<>> /\ head = 1
  /\ replies = [i \in Ids |-> 0] /\ expired = {}
Oldest == head - Len(journal)
Retained == {journal[k] : k \in DOMAIN journal}
NextJournal(i) == Append(IF Len(journal) = Window THEN Tail(journal) ELSE journal, i)

\* A client may delay an edit across any number of other writes.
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

\* One atomic commit of records, journal entry and head. A reply may reach the
\* caller or be lost after commit. A fault before commit rolls back everything.
\* AckEarly answers a failed commit; SplitCommit commits only one of room or
\* journal and acknowledges it; RetryExpired admits a request past the window.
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

\* Opening a 1.13.0 board crashed after saving its room with i and before
\* settling its pending journal entry. Settle reads room evidence; IgnoreRoom
\* discards the pending entry even though the room holds i.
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
