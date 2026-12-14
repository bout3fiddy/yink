----------------------------- MODULE Revisions -----------------------------
EXTENDS Naturals, Sequences
\* Serialized append-only edits, one unique record per request. A record
\* surviving at the intended clock is unambiguous recovery evidence here.
CONSTANTS Count, Window, AckEarly, RetryExpired, IgnoreRoom
ASSUME /\ Window >= 1 /\ Count > Window
Ids == 1..Count
VARIABLES base, pending, phase, room, journal, head, replies, expired
vars == <<base, pending, phase, room, journal, head, replies, expired>>
\* room is the durable sequence of record ids. journal is a bounded suffix.
\* base is captured once per client request. replies holds acknowledged
\* revision numbers, including those whose journal entries have rolled off.
Init ==
  /\ base = [i \in Ids |-> 0] /\ pending = 0 /\ phase = "idle"
  /\ room = <<>> /\ journal = <<>> /\ head = 1
  /\ replies = [i \in Ids |-> 0] /\ expired = {}
Oldest == head - Len(journal)
Retained == {journal[i] : i \in DOMAIN journal}
NextJournal == Append(IF Len(journal) = Window THEN Tail(journal) ELSE journal, pending)

\* A client may delay an edit across any number of other writes.
Read(i) == /\ base[i] = 0 /\ base' = [base EXCEPT ![i] = head]
           /\ UNCHANGED <<pending, phase, room, journal, head, replies, expired>>
Replay(i) ==
  /\ i \in Retained
  /\ LET pos == CHOOSE k \in DOMAIN journal : journal[k] = i
     IN replies' = [replies EXCEPT ![i] = Oldest + pos - 1]
  /\ UNCHANGED <<base, pending, phase, room, journal, head, expired>>
Expire(i) ==
  /\ i \notin Retained /\ base[i] > 0 /\ base[i] < Oldest
  /\ expired' = expired \cup {i}
  /\ UNCHANGED <<base, pending, phase, room, journal, head, replies>>
Intend(i) ==
  /\ i \notin Retained /\ base[i] > 0 /\ (RetryExpired \/ base[i] >= Oldest)
  /\ pending' = i /\ phase' = "intended"
  /\ UNCHANGED <<base, room, journal, head, replies, expired>>
Submit == /\ phase = "idle"
          /\ \E i \in Ids : Read(i) \/ Replay(i) \/ Expire(i) \/ Intend(i)

Apply == /\ phase = "intended" /\ phase' = "applied"
         /\ replies' = IF AckEarly THEN [replies EXCEPT ![pending] = head] ELSE replies
         /\ UNCHANGED <<base, pending, room, journal, head, expired>>
Save == /\ phase = "applied" /\ phase' = "saved"
        /\ room' = Append(room, pending)
        /\ UNCHANGED <<base, pending, journal, head, replies, expired>>
\* A fault before a file replacement leaves the preceding state. A fault
\* after replacement leaves the next state. No volatile change survives.
Crash == /\ pending # 0 /\ phase' = "recovering"
         /\ UNCHANGED <<base, pending, room, journal, head, replies, expired>>
Discard == /\ phase = "intended" \/ (phase = "recovering" /\ (Len(room) < head \/ IgnoreRoom))
           /\ phase' = "idle" /\ pending' = 0
           /\ UNCHANGED <<base, room, journal, head, replies, expired>>
Settle ==
  /\ phase = "saved" \/ (phase = "recovering" /\ Len(room) = head /\ ~IgnoreRoom)
  /\ journal' = NextJournal /\ head' = head + 1
  /\ phase' = "idle" /\ pending' = 0
  /\ \/ UNCHANGED replies
     \/ /\ phase = "saved" /\ replies' = [replies EXCEPT ![pending] = head]
  /\ UNCHANGED <<base, room, expired>>
Next == Submit \/ Apply \/ Save \/ Crash \/ Discard \/ Settle
Spec == Init /\ [][Next]_vars /\ WF_vars(Discard \/ Settle)

Durable == \A i \in Ids : replies[i] # 0 =>
              /\ replies[i] < head /\ room[replies[i]] = i
Once == \A j, k \in DOMAIN room : j # k => room[j] # room[k]
Settled == /\ (phase = "idle" => Len(room) = head - 1)
           /\ Len(journal) <= Window
           /\ journal = SubSeq(room, Oldest, head - 1)
NoReturn == /\ pending = 0 \/ (pending \notin expired /\ base[pending] >= Oldest)
            /\ expired \cap Retained = {}
ReplayStable == [][\A i \in Ids : replies[i] # 0 => replies'[i] = replies[i]]_vars
Recovery == (phase = "recovering") ~> (phase = "idle")
=============================================================================
