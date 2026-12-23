import { EventType } from "@ag-ui/core";
import { parseSSEStream, runHttpRequest } from "@ag-ui/client";
import { parseEvent, projectEvent } from "../../lib/agui.ts";
import { isEvent } from "../../lib/wire-names.ts";
import { A2UI_ACTIVITY } from "./a2ui.js";
import { STATE_CHANGES, STATE_FRAME, applyChanges } from "./state-changes.js";

export const ACTIVITY_BATCH = "temmo.activity-batch";
export const STREAM_ERROR = "temmo.stream-error";

/**
 * Collect activity rows until the server completes a reset or append batch, and turn each state-changes frame into the full state.
 * Throws when a frame does not follow the last one: the caller reconnects, and a new connection starts with the full state.
 */
export function projectUiEvents() {
  let items = [];
  let state = null;
  let frame = 0;
  const follow = expected => { if (!state || expected !== frame) throw new Error("A state frame was missed"); };
  return raw => {
    const event = parseEvent(raw);
    if (!event) return null;
    if (event.type === EventType.STATE_SNAPSHOT) {
      state = event.snapshot;
      frame = 0;
      return { type: event.type, event: "state", data: state };
    }
    if (event.type === EventType.CUSTOM && isEvent(event.name, STATE_CHANGES)) {
      follow(event.value.frame - 1);
      state = applyChanges(state, event.value);
      frame = event.value.frame;
      return { type: event.type, event: "state", data: state };
    }
    if (event.type === EventType.CUSTOM && isEvent(event.name, STATE_FRAME)) {
      follow(event.value.frame);
      return null;
    }
    if (event.type === EventType.ACTIVITY_SNAPSHOT && event.activityType === A2UI_ACTIVITY && Array.isArray(event.content.a2ui_operations)) {
      return { type: event.type, event: "surface", data: { id: event.messageId, operations: event.content.a2ui_operations } };
    }
    if (event.type === EventType.CUSTOM && isEvent(event.name, STREAM_ERROR)) {
      return { type: event.type, event: "problem", data: event.value };
    }
    if (event.type === EventType.CUSTOM && isEvent(event.name, ACTIVITY_BATCH)) {
      if (typeof event.value?.reset !== "boolean") return null;
      const data = { reset: event.value.reset, items };
      items = [];
      return { type: event.type, event: "activity", data };
    }
    const meta = event.metadata?.temmoUi;
    if (!meta) return null;
    const row = projectEvent(event);
    if (row?.kind !== "activity") return null;
    const { id, time, attachment } = meta;
    const { from, session, harness, type, tool, callId, input, output, agent, compaction, clear, modelSwitch } = row;
    items.push({
      id, time, agent: from + "#" + session, harness, type,
      ...(tool ? { tool } : {}), ...(callId ? { callId } : {}),
      ...(input ? { input } : {}), ...(output ? { output } : {}),
      ...(agent ? { subagent: agent } : {}), ...(attachment ? { attachment } : {}),
      ...(compaction ? { compaction } : {}), ...(clear ? { clear } : {}), ...(modelSwitch ? { modelSwitch } : {}),
    });
    return null;
  };
}

export function subscribeUiEvents(fetchResponse, observer) {
  const project = projectUiEvents();
  let failed = false;
  let subscription = null;
  subscription = parseSSEStream(runHttpRequest(fetchResponse)).subscribe({
    ...observer,
    next(raw) {
      if (failed) return;
      let update;
      try { update = project(raw); } catch (error) { failed = true; subscription?.unsubscribe(); observer.error?.(error); return; }
      if (update) observer.next(update);
    },
  });
  return subscription;
}
