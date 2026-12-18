----------------------------- MODULE Canvas -----------------------------
EXTENDS Naturals
\* Two devices. One shape, a disjoint edit and an agent save with a
\* captured generation and content hash. A delete is a new revision too.
\* Beside them, a page's strokes on their way to the board's disk. A push is
\* applied to the room and committed in one transaction, and only then answered.
\* A commit can fail, leaving room and disk as they were, and the board can stop
\* at any moment, losing what was on the wire. The page holds a stroke until it is
\* answered, connects again after a drop and pushes what it still holds; a stroke
\* is a record put by its id, so pushing it again lands it once. Assumes the page
\* keeps what it holds while open. Crash means the board process dies. AckedKept
\* relies on the atomic WAL commit surviving that death. A power cut can lose the
\* last moments of ink and is outside this model.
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

\* The person draws a stroke. It shows on the page at once, held there unanswered.
\* A page showing an error takes no more ink.
Stroke == /\ drawn < Strokes /\ link # "error"
          /\ drawn' = drawn + 1 /\ pending' = pending \cup {drawn + 1}
          /\ UNCHANGED <<sent, answered, room, disk, link, faults>>
\* The page pushes a stroke it holds, once on each connection.
Push(s) == /\ link = "up" /\ s \in pending \ (sent \cup answered)
           /\ sent' = sent \cup {s}
           /\ UNCHANGED <<drawn, pending, answered, room, disk, link, faults>>
\* One transaction applies the push and commits it; then the board answers.
\* AckEarly is the board before this rule: it answers from memory, saves later.
Commit(s) == /\ s \in sent /\ sent' = sent \ {s} /\ answered' = answered \cup {s}
             /\ room' = room \cup {s} /\ disk' = IF AckEarly THEN disk ELSE disk \cup {s}
             /\ UNCHANGED <<drawn, pending, link, faults>>
\* The whole room saved a moment after the pen rests; only under AckEarly is the
\* room ever ahead of its disk.
Save == /\ disk # room /\ disk' = room
        /\ UNCHANGED <<drawn, pending, sent, answered, room, link, faults>>
\* A failed commit changes nothing and is never answered. Its page is let go as a
\* drop (1013) and connects again; a page told of an error (4099) stops for good.
Fail(s) == /\ s \in sent /\ faults < Faults /\ faults' = faults + 1
           /\ IF AckFailed
              THEN /\ sent' = sent \ {s} /\ answered' = answered \cup {s}
                   /\ room' = room \cup {s} /\ UNCHANGED link
              ELSE /\ sent' = {} /\ answered' = {} /\ UNCHANGED room
                   /\ link' = IF FailAsError THEN "error" ELSE "down"
           /\ UNCHANGED <<drawn, pending, disk>>
\* The page hears its stroke is saved and stops holding it.
Ack(s) == /\ s \in answered /\ answered' = answered \ {s} /\ pending' = pending \ {s}
          /\ UNCHANGED <<drawn, sent, room, disk, link, faults>>
\* The board stops and starts again from its disk; what was on the wire is gone.
Crash == /\ faults < Faults /\ faults' = faults + 1
         /\ room' = disk /\ sent' = {} /\ answered' = {}
         /\ link' = IF link = "error" THEN "error" ELSE "down"
         /\ UNCHANGED <<drawn, pending, disk>>
\* The page connects again: the board as it is now, its own strokes over it.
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
\* Every stroke drawn is on the disk, or still held by a page that will push it
\* again. A page lets a stroke go only when told it is saved, so a restart keeps
\* every stroke a page was told is saved, and a failed commit loses none.
AckedKept == \A s \in 1..drawn : s \in disk \/ (s \in pending /\ link # "error")
=============================================================================
