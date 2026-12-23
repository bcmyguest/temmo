---------------------------- MODULE WakeClose ----------------------------
(* One owned session in runner/runner.ts: its session workflow (sessionWorkflow) and its durable input queue, send(),    *)
(* close(), a bus direct message through deliver(), and the wake workflow (wakeWorkflow) that builds a runtime on the  *)
(* same owned record once the session has ended. `rt` is the runtime sessions.get(address) returns: the session        *)
(* workflow's, or the wake's after WakeBuild. `closing` is the session runtime's mark; a wake's runtime never has one. *)
(* Input queued by send() always lands on the session workflow's queue: before the fix send() used record.workflowId, *)
(* which a wake leaves naming the session workflow, and after it a woken runtime refuses input, so the wake's own      *)
(* input queue is never written. The wake reads only its WAKE_TOPIC queue (wakeQ). Wakes of one address run one after  *)
(* another, so one wake slot stands for the chain.                                                                     *)
(*   WokenSend   = TRUE: send() to a woken runtime answers 409 (479bc6cb).                                             *)
(*   CloseDirect = TRUE: close() and the close batch mark the runtime closing; send() answers 409 while it closes;       *)
(*                 deliver() turns a direct message into a wake; the close batch's other input is woken or reported,   *)
(*                 not discarded; a wake started during the close waits for the session workflow to end (479bc6cb).    *)
(*   ChildWake   = TRUE: a closed spawned child is never woken; its queued input is reported undelivered (e1b2c37d).    *)
(*   FyiHold     = TRUE: an fyi direct message (Fyi) never starts a turn: the session loop holds an fyi-only batch until  *)
(*                 the next input, deliver() starts no wake for one, and the close step wakes for none alone.          *)
(*   CarryClose   = TRUE: input carried behind a slash command checks for a queued close before it runs, and joins its   *)
(*                 undelivered input; without it the carried input ran as turns after the close.                       *)
EXTENDS Naturals, FiniteSets

CONSTANTS Ops, Directs, Fyi, WokenSend, CloseDirect, ChildWake, FyiHold, CarryClose

ASSUME Fyi \subseteq Directs

VARIABLES sw, status, rt, closing, closeQueued, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun, held, fyiTurn, carried, lateTurn

vars == <<sw, status, rt, closing, closeQueued, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun, held, fyiTurn, carried, lateTurn>>

Msgs == Ops \cup Directs

(* sw: live (the recv:input loop), endSession (took the close batch; awaits the harness close), done.                 *)
(* wk: none (no wake in wakeTail), wait (started; waits for the gate and a closing session), built (runtime() ran),     *)
(* run (a wake turn), between (the turn ended; wake.more decides).                                                    *)
(* dir: bus (not read from the stream), checked (passed deliver's gate, caching attachments), done.                    *)
TypeOK ==
  /\ sw \in {"live", "endSession", "done"}
  /\ status \in {"idle", "running", "ended"}
  /\ rt \in {"session", "wake"}
  /\ closing \in BOOLEAN
  /\ closeQueued \in BOOLEAN
  /\ inputQ \subseteq Msgs
  /\ unread \subseteq Msgs
  /\ wk \in {"none", "wait", "built", "run", "between"}
  /\ wakeQ \subseteq Directs
  /\ spawned \in BOOLEAN
  /\ dir \in [Directs -> {"bus", "checked", "done"}]
  /\ tried \subseteq Ops
  /\ accepted \subseteq Msgs
  /\ read \subseteq Msgs
  /\ reported \subseteq Msgs
  /\ left \subseteq Directs
  /\ rerun \in BOOLEAN
  /\ held \subseteq Fyi
  /\ fyiTurn \in BOOLEAN
  /\ carried \subseteq Msgs
  /\ lateTurn \in BOOLEAN

(* The session has claimed its record and run its first prompt; it may be a spawned child (spawn and parent set). *)
Init ==
  /\ sw = "live"
  /\ status = "idle"
  /\ rt = "session"
  /\ closing = FALSE
  /\ closeQueued = FALSE
  /\ inputQ = {}
  /\ unread = {}
  /\ wk = "none"
  /\ wakeQ = {}
  /\ spawned \in BOOLEAN
  /\ dir = [d \in Directs |-> "bus"]
  /\ tried = {}
  /\ accepted = {}
  /\ read = {}
  /\ reported = {}
  /\ left = {}
  /\ rerun = FALSE
  /\ held = {}
  /\ fyiTurn = FALSE
  /\ carried = {}
  /\ lateTurn = FALSE

Woken == rt = "wake"
(* The closing mark of the runtime send() and deliver() find now. *)
RtClosing == ~Woken /\ closing

(* send()'s refusals: ended, woken (WokenSend), closing (CloseDirect, which is the only writer of closing). *)
Refused == status = "ended" \/ (WokenSend /\ Woken) \/ RtClosing

(* send() answers "queued" or "sent": the input is on the session workflow's queue. *)
Accept(m) ==
  /\ inputQ' = inputQ \cup {m}
  /\ accepted' = accepted \cup {m}

(* wake(): the message joins the wake's WAKE_TOPIC queue, starting a wake when none is in wakeTail. *)
ToWake(ms) ==
  /\ wakeQ' = wakeQ \cup ms
  /\ wk' = IF wk = "none" /\ ms # {} THEN "wait" ELSE wk
  /\ accepted' = accepted \cup ms

(* The operator (or a peer through the runner API) calls send() with a text. *)
Send(o) ==
  /\ o \in Ops \ tried
  /\ tried' = tried \cup {o}
  /\ IF Refused THEN UNCHANGED <<inputQ, accepted>> ELSE Accept(o)
  /\ UNCHANGED <<sw, status, rt, closing, closeQueued, unread, wk, wakeQ, spawned, dir, read, reported, left, rerun, held, fyiTurn, carried, lateTurn>>

(* An fyi message that may not start a turn by itself. *)
HeldBack(ms) == FyiHold /\ ms \subseteq Fyi

(* deliver(), up to the attachment cache: an ended, closing or woken session takes a direct message as a wake; a closing *)
(* spawned child takes none (ChildWake), nor does anyone an fyi (FyiHold), and the message stays unread on the bus.     *)
DeliverCheck(d) ==
  /\ dir[d] = "bus"
  /\ dir' = [dir EXCEPT ![d] = IF status = "ended" \/ RtClosing \/ wk # "none" THEN "done" ELSE "checked"]
  /\ IF status = "ended" \/ RtClosing \/ wk # "none"
     THEN IF (ChildWake /\ RtClosing /\ spawned) \/ HeldBack({d})
          THEN left' = left \cup {d} /\ UNCHANGED <<wk, wakeQ, accepted>>
          ELSE ToWake({d}) /\ UNCHANGED left
     ELSE UNCHANGED <<wk, wakeQ, accepted, left>>
  /\ UNCHANGED <<sw, status, rt, closing, closeQueued, inputQ, unread, spawned, tried, read, reported, rerun, held, fyiTurn, carried, lateTurn>>

(* deliver() after the cache: send() with the message as `wake`. A refusal while the captured (session) runtime closes   *)
(* turns into a wake, except for a spawned child under ChildWake; any other refusal is logged and the message stays on  *)
(* the bus. The gate passed only on the session runtime, so `closing` is the captured runtime's mark.                  *)
DeliverSend(d) ==
  /\ dir[d] = "checked"
  /\ dir' = [dir EXCEPT ![d] = "done"]
  /\ IF ~Refused
     THEN Accept(d) /\ UNCHANGED <<wk, wakeQ, left>>
     ELSE IF closing /\ (ChildWake => ~spawned) /\ ~HeldBack({d})
          THEN ToWake({d}) /\ UNCHANGED <<inputQ, left>>
          ELSE left' = left \cup {d} /\ UNCHANGED <<inputQ, wk, wakeQ, accepted>>
  /\ UNCHANGED <<sw, status, rt, closing, closeQueued, unread, spawned, tried, read, reported, rerun, held, fyiTurn, carried, lateTurn>>

(* close() on the session runtime: mark closing (CloseDirect), then queue {close:true}. The interrupt of a running turn   *)
(* is TurnEnd. close() on a woken runtime only interrupts the wake's run (the wake closes itself), so it is WakeTurnEnd. *)
Close ==
  /\ ~Woken /\ sw = "live" /\ status # "ended" /\ ~closeQueued
  /\ closing' = (closing \/ CloseDirect)
  /\ closeQueued' = TRUE
  /\ UNCHANGED <<sw, status, rt, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun, held, fyiTurn, carried, lateTurn>>

(* recv:input takes the whole queue. A batch with the close ends the loop: CloseDirect marks closing and keeps the rest,   *)
(* and any held fyi, as `unread`; without it the rest was discarded. A slash command runs as its own turn, so a batch may  *)
(* split: any part of it is the next turn and the rest is `carried` (order is not modelled). Carried input runs before the *)
(* queue is read again, unless a close is queued (CarryClose). An fyi-only part is held (FyiHold); a later other part runs with it, or without it   *)
(* when that part is a command. lateTurn: a turn started with the close already queued.                                  *)
Recv ==
  /\ sw = "live" /\ status = "idle" /\ (inputQ # {} \/ closeQueued \/ carried # {})
  /\ LET reads == carried = {} \/ (CarryClose /\ closeQueued)
         taken == carried \cup (IF reads THEN inputQ ELSE {})
     IN /\ inputQ' = IF reads THEN {} ELSE inputQ
        /\ IF closeQueued /\ reads
           THEN /\ sw' = "endSession"
                /\ closing' = (closing \/ CloseDirect)
                /\ unread' = IF CloseDirect THEN taken \cup held ELSE {}
                /\ held' = {}
                /\ carried' = {}
                /\ closeQueued' = FALSE
                /\ UNCHANGED <<status, read, fyiTurn, lateTurn>>
           ELSE \E part \in SUBSET taken \ {{}} :
                /\ carried' = taken \ part
                /\ IF HeldBack(part)
                   THEN /\ held' = held \cup part
                        /\ UNCHANGED <<sw, status, closing, unread, closeQueued, read, fyiTurn, lateTurn>>
                   ELSE \E with \in {held, {}} :
                        /\ read' = read \cup part \cup with
                        /\ status' = "running"
                        /\ fyiTurn' = (fyiTurn \/ (part \cup with) \subseteq Fyi)
                        /\ lateTurn' = (lateTurn \/ closeQueued)
                        /\ held' = held \ with
                        /\ UNCHANGED <<sw, closing, unread, closeQueued>>
  /\ UNCHANGED <<rt, wk, wakeQ, spawned, dir, tried, accepted, reported, left, rerun>>

TurnEnd ==
  /\ ~Woken /\ status = "running"
  /\ status' = "idle"
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, wk, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun, held, fyiTurn, carried, lateTurn>>

(* The close step: endSession's harness close returns and the record is ended. Direct messages in the close batch start a *)
(* wake, unless the session is a spawned child (ChildWake) or they are all fyi (FyiHold); the rest get "input not        *)
(* delivered".                                                                                                          *)
EndSession ==
  /\ sw = "endSession"
  /\ sw' = "done"
  /\ status' = "ended"
  /\ unread' = {}
  /\ LET woken == IF (ChildWake /\ spawned) \/ HeldBack(unread \cap Directs) THEN {} ELSE unread \cap Directs
     IN /\ ToWake(woken)
        /\ reported' = reported \cup (unread \ woken)
  /\ UNCHANGED <<rt, closing, closeQueued, inputQ, spawned, dir, tried, read, left, rerun, held, fyiTurn, carried, lateTurn>>

(* The wake passes its gate and, when the runtime it finds is closing, waits for the session workflow's result; then     *)
(* runtime() replaces the session's runtime with one on the same owned record.                                         *)
WakeBuild ==
  /\ wk = "wait"
  /\ RtClosing => sw = "done"
  /\ wk' = "built"
  /\ rt' = "wake"
  /\ UNCHANGED <<sw, status, closing, closeQueued, inputQ, unread, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun, held, fyiTurn, carried, lateTurn>>

(* wake.reserve and wake.send: the batch is read and the record goes running. A spawned child's wake reruns its task.   *)
WakeSend ==
  /\ wk \in {"built", "between"} /\ wakeQ # {}
  /\ read' = read \cup wakeQ
  /\ wakeQ' = {}
  /\ status' = "running"
  /\ wk' = "run"
  /\ rerun' = (rerun \/ spawned)
  /\ fyiTurn' = (fyiTurn \/ wakeQ \subseteq Fyi)
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, spawned, dir, tried, accepted, reported, left, held, carried, lateTurn>>

WakeTurnEnd ==
  /\ wk = "run"
  /\ status' = "idle"
  /\ wk' = "between"
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun, held, fyiTurn, carried, lateTurn>>

(* wake.more finds nothing: wake.close ends the record and the wake leaves wakeTail. *)
WakeClose ==
  /\ wk \in {"built", "between"} /\ wakeQ = {}
  /\ status' = "ended"
  /\ wk' = "none"
  /\ UNCHANGED <<sw, rt, closing, closeQueued, inputQ, unread, wakeQ, spawned, dir, tried, accepted, read, reported, left, rerun, held, fyiTurn, carried, lateTurn>>

Next ==
  \/ \E d \in Directs : DeliverCheck(d) \/ DeliverSend(d)
  \/ \E o \in Ops : Send(o)
  \/ Close \/ Recv \/ TurnEnd \/ EndSession
  \/ WakeBuild \/ WakeSend \/ WakeTurnEnd \/ WakeClose

Spec == Init /\ [][Next]_vars

(* Input a workflow will still read: the live session's queue, the close batch before the close step, the wake's queue. *)
Held == (IF sw = "live" THEN inputQ \cup held \cup carried ELSE {}) \cup unread \cup wakeQ

(* Every accepted input (send() answered queued or sent, or deliver() handed it to a wake) is read by a live workflow,  *)
(* reported undelivered, or still held for one; none is answered and then dropped.                                      *)
NoLostInput == \A m \in accepted : m \in read \cup reported \cup Held

(* A message on the wake path has a wake to read it. *)
WakeQueued == wakeQ # {} => wk # "none"

(* A closed spawned child never reruns its task. *)
NoChildRerun == spawned => ~rerun

(* No turn, of the session or of a wake, runs on fyi input alone. *)
NoFyiTurn == ~fyiTurn

(* No turn of the session starts once its close is queued. *)
NoTurnAfterClose == ~lateTurn

(* A wake builds its runtime only after the session workflow has ended: one live workflow per owned record. *)
OneWorkflowLive == wk \in {"built", "run", "between"} => sw = "done"
=============================================================================
