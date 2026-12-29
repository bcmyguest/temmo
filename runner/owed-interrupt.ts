// The owed interrupt of a turn that is starting: one Stop intent must cut its harness exactly once.
//
// A Stop that arrives before the send lands cannot cut the harness yet: Codex reports the run after its send
// returns, and an interrupt before that report does nothing. The interrupt is owed to the turn, and the send's
// turnSent delivers it when the send lands, immediately if the run is already recorded, else remembered until
// RUN_STARTED. A late Stop that arrives after the send landed must not cut the harness beside that owed
// interrupt, and a stop that reached the harness directly must not be repeated when the send lands.
// s.interruptOwed keeps that single delivery honest.

// oxlint-disable-next-line typescript/no-explicit-any -- session runtimes are JSON
type Json = any;

/** A fresh starting turn owes nothing: no Stop has asked for its harness to be cut yet. */
export function startFresh(s: Json) { s.onRunStarted = null; s.interruptOwed = false; }

/** A Stop, Close or interrupting message cut the starting turn short: the harness owes it that interrupt. */
export function startCut(s: Json) { s.interruptOwed = true; }

/** True when the owed interrupt is remembered: it fires at RUN_STARTED, so a late stop leaves the harness alone. */
export function interruptRemembered(s: Json) { return s.onRunStarted; }

/** True when the send landed with the owed interrupt still undelivered: the harness must still be cut. */
export function owesCut(s: Json) { return s.interruptOwed; }

/** A stop reached the harness directly, so the owed interrupt is delivered: the send must not repeat the cut. */
export function cutDelivered(s: Json) { s.interruptOwed = false; }
