----------------------------- MODULE Workspace -----------------------------
EXTENDS Naturals
\* A person at Home, a paired drawing device, a stage, and an agent.
\* A is the project board. B is an unrelated board with the same page name.
\* Presentation is asynchronous. Network and host may fail between steps.
CONSTANTS Mode, Reroute, OldPaint, SkipReview, LateWrite, EarlyCheck
VARIABLES place, link, project, page, input, pending, job, scene, revision,
          preview, stage, frame, checked, other
vars == <<place,link,project,page,input,pending,job,scene,revision,
          preview,stage,frame,checked,other>>
AtBoard == place = "A" /\ project # "gone"
Live == AtBoard /\ link = "online"
Init == /\ place = "home" /\ link = "unpaired" /\ project = "filed"
        /\ page = 1 /\ input = "blank" /\ pending = FALSE /\ job = "none"
        /\ scene = "blank" /\ revision = 0 /\ preview = 0
        /\ stage = 0 /\ frame = 0 /\ checked = FALSE /\ other = 0
Connect == /\ link # "online" /\ link' = "online"
           /\ UNCHANGED <<place,project,page,input,pending,job,scene,revision,
                           preview,stage,frame,checked,other>>
Disconnect == /\ link = "online" /\ link' \in {"offline","unpaired"}
              /\ UNCHANGED <<place,project,page,input,pending,job,scene,revision,
                              preview,stage,frame,checked,other>>
Navigate == /\ link = "online" /\ place' \in {"home","A","B"}
            /\ (place' = "A" => project # "gone")
            /\ UNCHANGED <<link,project,page,input,pending,job,scene,revision,
                            preview,stage,frame,checked,other>>
TurnPage == /\ Live /\ page' = 3-page
            /\ UNCHANGED <<place,link,project,input,pending,job,scene,revision,
                            preview,stage,frame,checked,other>>
Unfile == /\ project = "filed" /\ project' = "loose"
          /\ UNCHANGED <<place,link,page,input,pending,job,scene,revision,
                          preview,stage,frame,checked,other>>
Draw == /\ Live /\ page = 1 /\ scene = "blank"
        /\ scene' = "ink" /\ revision' = 1
        /\ UNCHANGED <<place,link,project,page,input,pending,job,preview,stage,frame,checked,other>>
Prepare == /\ Live /\ page = 1 /\ scene = "ink" /\ input = "blank"
           /\ input' = IF Mode = "voice" THEN "recording" ELSE "ready"
           /\ UNCHANGED <<place,link,project,page,pending,job,scene,revision,
                           preview,stage,frame,checked,other>>
StopRecording == /\ input = "recording" /\ AtBoard /\ input' = "ready"
                 /\ UNCHANGED <<place,link,project,page,pending,job,scene,revision,
                                 preview,stage,frame,checked,other>>
Send == /\ Live /\ page = 1 /\ input = "ready"
        /\ input' = "sent" /\ pending' = TRUE
        /\ UNCHANGED <<place,link,project,page,job,scene,revision,preview,stage,frame,checked,other>>
\* A reply can be lost. Retry and background reconciliation use the captured
\* board and page even if the person moved on. A guest needs owner approval.
Deliver == /\ pending /\ link = "online" /\ project # "gone"
           /\ other' = IF Reroute /\ place = "B" THEN 1 ELSE other
           /\ job' = IF job # "none" THEN job ELSE IF Mode = "guest" THEN "review" ELSE "queued"
           /\ pending' \in BOOLEAN
           /\ UNCHANGED <<place,link,project,page,input,scene,revision,preview,stage,frame,checked>>
Decide == /\ job = "review" /\ Live /\ job' \in {"queued","dismissed"}
          /\ UNCHANGED <<place,link,project,page,input,pending,scene,revision,
                          preview,stage,frame,checked,other>>
Take == /\ (job = "queued" \/ (SkipReview /\ job = "review"))
        /\ job' = "working"
        /\ UNCHANGED <<place,link,project,page,input,pending,scene,revision,
                        preview,stage,frame,checked,other>>
Interrupt == /\ job \in {"working","queued","proposed"} /\ job' = "interrupted"
             /\ preview' = 0
             /\ UNCHANGED <<place,link,project,page,input,pending,scene,revision,
                             stage,frame,checked,other>>
Propose == /\ job = "working" /\ job' = "proposed" /\ preview' = revision
           /\ UNCHANGED <<place,link,project,page,input,pending,scene,revision,
                           stage,frame,checked,other>>
Edit == /\ Live /\ page = 1 /\ job = "proposed" /\ scene = "ink"
        /\ revision' = 2 /\ scene' = "newInk"
        /\ UNCHANGED <<place,link,project,page,input,pending,job,preview,stage,frame,checked,other>>
Apply == /\ job = "proposed" /\ (LateWrite \/ revision = preview)
         /\ job' = "saved" /\ scene' = "agent" /\ revision' = revision+1
         /\ UNCHANGED <<place,link,project,page,input,pending,preview,stage,frame,checked,other>>
Answer == /\ job = "saved" /\ job' = "answered"
          /\ UNCHANGED <<place,link,project,page,input,pending,scene,revision,
                          preview,stage,frame,checked,other>>
Check == /\ link = "online" /\ place \in {"home","A"}
         /\ (job = "answered" \/ (EarlyCheck /\ job = "working")) /\ checked' = TRUE
         /\ UNCHANGED <<place,link,project,page,input,pending,job,scene,revision,
                         preview,stage,frame,other>>
Undo == /\ Live /\ page = 1 /\ scene = "agent"
        /\ scene' = "restored" /\ revision' = revision+1
        /\ UNCHANGED <<place,link,project,page,input,pending,job,preview,stage,frame,checked,other>>
Render == /\ frame' = revision /\ UNCHANGED <<place,link,project,page,input,pending,job,scene,
                                              revision,preview,stage,checked,other>>
Paint == /\ (OldPaint \/ frame >= stage) /\ stage' = frame
         /\ UNCHANGED <<place,link,project,page,input,pending,job,scene,revision,
                         preview,frame,checked,other>>
\* The stage may see a newer room marker while an old render is in flight.
LiveUpdate == /\ stage' = revision
              /\ UNCHANGED <<place,link,project,page,input,pending,job,scene,revision,
                              preview,frame,checked,other>>
Delete == /\ link = "online" /\ project # "gone" /\ place = "home"
          /\ project' = "gone" /\ job' = "gone" /\ checked' = FALSE
          /\ UNCHANGED <<place,link,page,input,pending,scene,revision,preview,stage,frame,other>>
Next == Connect \/ Disconnect \/ Navigate \/ TurnPage \/ Unfile \/ Draw \/ Prepare
        \/ StopRecording \/ Send \/ Deliver \/ Decide \/ Take \/ Interrupt \/ Propose
        \/ Edit \/ Apply \/ Answer \/ Check \/ Undo \/ Render \/ Paint \/ LiveUpdate \/ Delete
Spec == Init /\ [][Next]_vars /\ WF_vars(LiveUpdate)
Scoped == other = 0 /\ (project = "gone" => job = "gone" /\ place # "A")
Ordered == stage <= revision /\ frame <= revision /\ revision <= 3
Finished == checked => job = "answered" /\ scene \in {"agent","restored"}
Review == [][job = "review" => job' # "working"]_vars
NoClobber == [][scene = "newInk" => scene' = scene]_vars
NoRegression == [][stage' >= stage]_vars
SavedFirst == [][job' = "answered" => job \in {"saved","answered"}]_vars
Converges == <>([](stage = revision))
=============================================================================
