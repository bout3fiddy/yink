----------------------------- MODULE Canvas -----------------------------
EXTENDS Naturals
\* Two devices. One shape, a disjoint edit and an agent save with a
\* captured generation and content hash. A delete is a new revision too.
CONSTANTS Max, IgnoreHash, SkipHead, ReuseRoot, PartialEdit
VARIABLES generation, head, body, binding, captured, undo, author, deleted
vars == <<generation,head,body,binding,captured,undo,author,deleted>>
Init == /\ generation = 1 /\ head = 1 /\ body = "ink" /\ binding = TRUE
        /\ captured = <<0,"",0>> /\ undo = 0 /\ author = FALSE /\ deleted = FALSE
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
Next == Read \/ Draw \/ Erase \/ Elsewhere \/ Edit \/ Tap \/ Revert \/ Replace
Spec == Init /\ [][Next]_vars
Whole == (body = "gone") = ~binding
NoOldWrites == [][Edit => captured[1] = generation]_vars
UnchangedTarget == [][Edit => body = captured[2]]_vars
Latest == [][Revert => head = undo]_vars
History == /\ head \in 1..Max /\ (deleted = (generation = 2))
           /\ (author => body = "agent")
=============================================================================
