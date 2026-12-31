"use client";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { A2uiSurface, createComponentImplementation } from "@a2ui/react/v0_9";
import { MessageProcessor } from "@a2ui/web_core/v0_9";
import { temmoCatalog } from "@/lib/a2ui-catalog";
import { OptionPicker } from "./option-picker";
import { ButtonImpl, ChipImpl, TextFieldImpl } from "./controls";
import { ScriptImpl } from "./script";
import { ScriptApi } from "@/lib/a2ui-run-catalog";

// The command, path or message a permission asks about, drawn literally: the basic Text would read its * and _ as Markdown.
const CommandImpl = createComponentImplementation({ ...ScriptApi, name: "Command" }, ({ props }) => <pre
  className="max-h-60 w-full overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{props.text}</pre>);
const catalog = temmoCatalog([OptionPicker, ButtonImpl, TextFieldImpl, ChipImpl, ScriptImpl, CommandImpl]);

function withCommands(operations) {
  return operations.map(op => op.updateComponents ? { ...op, updateComponents: { ...op.updateComponents,
    components: op.updateComponents.components.map(item => item.id === "summary" && item.component === "Text" ? { ...item, component: "Command" } : item) } } : op);
}

// Builds the surface from its operations; a protocol error throws, so the boundary shows the card.
export default function Rendered({ id, operations, submit }) {
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const surface = useMemo(() => {
    const processor = new MessageProcessor([catalog], userAction => submitRef.current?.({ forwardedProps: { a2uiAction: { userAction } } }));
    const errors = processor.processMessagesWithErrors(withCommands(operations));
    if (errors.length) throw new Error(errors[0].error.message);
    const built = processor.model.surfacesMap.get(id);
    if (!built) throw new Error("A2UI surface " + id + " was not created");
    return built;
  }, [id, operations]);
  // The library draws a new surface one frame late; rendering again before the paint fills it in time.
  const [, fill] = useState(null);
  useLayoutEffect(() => fill(surface), [surface]);
  return <A2uiSurface surface={surface}/>;
}
