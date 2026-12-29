----------------------------- MODULE Canvas -----------------------------
EXTENDS Naturals
CONSTANTS Max, IgnoreHash, SkipHead, ReuseRoot, PartialEdit,
          Strokes, Faults, AckEarly, AckFailed, FailAsError
VARIABLES generation, head, body, binding, captured, undo, author, deleted,
          drawn, pending, sent, answered, room, disk, link, faults
shared == <<generation,head,body,binding,captured,undo,author,deleted>>
ink == <<drawn,pending,sent,answered,room,disk,link,faults>>
vars == <<shared,ink>>
Init == /\ generation = 1 /\ head = 1 /\ body = "ink" /\ binding = TRUE
        /\ captured = <<0,"",0>> /\ undo = 0 /\ author = FALSE /\ deleted = FALSE
        /\ drawn = 0 /\ pending = {} /\ sent = {} /\ answered = {}
        /\ room = {} /\ disk = {} /\ link = "up" /\ faults = 0
Read == /\ captured' = <<generation,body,head>>
        /\ UNCHANGED <<generation,head,body,binding,undo,author,deleted>>
Change(content,attached) ==
    /\ head < Max /\ head' = head+1 /\ body' = content /\ binding' = attached
    /\ UNCHANGED <<generation,captured,undo,deleted>>
Draw == /\ body # "gone" /\ Change("drawn",binding) /\ author' = FALSE
Erase == /\ body # "gone" /\ Change("gone",PartialEdit) /\ author' = FALSE
Elsewhere == /\ Change(body,binding) /\ author' = FALSE
Edit == /\ captured[1] > 0 /\ captured[2] \in {"ink","drawn"}
        /\ (ReuseRoot \/ captured[1] = generation)
        /\ (IgnoreHash \/ captured[2] = body)
        /\ Change("agent",TRUE) /\ author' = TRUE
Tap == /\ body = "agent" /\ undo' = head
       /\ UNCHANGED <<generation,head,body,binding,captured,author,deleted>>
Revert == /\ undo > 0 /\ (SkipHead \/ undo = head) /\ body = "agent"
          /\ Change("restored",TRUE) /\ author' = FALSE
Replace == /\ generation = 1 /\ generation' = 2 /\ head' = 1
           /\ body' = "ink" /\ binding' = TRUE /\ author' = FALSE
           /\ undo' = 0 /\ deleted' = TRUE /\ UNCHANGED captured

Stroke == /\ drawn < Strokes /\ link # "error"
          /\ drawn' = drawn + 1 /\ pending' = pending \cup {drawn + 1}
          /\ UNCHANGED <<sent, answered, room, disk, link, faults>>
Push(s) == /\ link = "up" /\ s \in pending \ (sent \cup answered)
           /\ sent' = sent \cup {s}
           /\ UNCHANGED <<drawn, pending, answered, room, disk, link, faults>>
Commit(s) == /\ s \in sent /\ sent' = sent \ {s} /\ answered' = answered \cup {s}
             /\ room' = room \cup {s} /\ disk' = IF AckEarly THEN disk ELSE disk \cup {s}
             /\ UNCHANGED <<drawn, pending, link, faults>>
Save == /\ disk # room /\ disk' = room
        /\ UNCHANGED <<drawn, pending, sent, answered, room, link, faults>>
Fail(s) == /\ s \in sent /\ faults < Faults /\ faults' = faults + 1
           /\ IF AckFailed
              THEN /\ sent' = sent \ {s} /\ answered' = answered \cup {s}
                   /\ room' = room \cup {s} /\ UNCHANGED link
              ELSE /\ sent' = {} /\ answered' = {} /\ UNCHANGED room
                   /\ link' = IF FailAsError THEN "error" ELSE "down"
           /\ UNCHANGED <<drawn, pending, disk>>
Ack(s) == /\ s \in answered /\ answered' = answered \ {s} /\ pending' = pending \ {s}
          /\ UNCHANGED <<drawn, sent, room, disk, link, faults>>
Crash == /\ faults < Faults /\ faults' = faults + 1
         /\ room' = disk /\ sent' = {} /\ answered' = {}
         /\ link' = IF link = "error" THEN "error" ELSE "down"
         /\ UNCHANGED <<drawn, pending, disk>>
Reconnect == /\ link = "down" /\ link' = "up"
             /\ UNCHANGED <<drawn, pending, sent, answered, room, disk, faults>>

Next == \/ /\ \/ Read \/ Draw \/ Erase \/ Elsewhere \/ Edit \/ Tap \/ Revert \/ Replace
           /\ UNCHANGED ink
        \/ /\ \/ Stroke \/ Save \/ Crash \/ Reconnect
              \/ \E s \in 1..Strokes : Push(s) \/ Commit(s) \/ Fail(s) \/ Ack(s)
           /\ UNCHANGED shared
Spec == Init /\ [][Next]_vars
Whole == (body = "gone") = ~binding
NoOldWrites == [][Edit => captured[1] = generation]_vars
UnchangedTarget == [][Edit => body = captured[2]]_vars
Latest == [][Revert => head = undo]_vars
History == /\ head \in 1..Max /\ (deleted = (generation = 2))
           /\ (author => body = "agent")
AckedKept == \A s \in 1..drawn : s \in disk \/ (s \in pending /\ link # "error")
=============================================================================
