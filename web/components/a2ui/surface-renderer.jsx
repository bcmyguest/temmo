"use client";
import { useMemo, useRef } from "react";
import { A2uiSurface } from "@a2ui/react/v0_9";
import { MessageProcessor } from "@a2ui/web_core/v0_9";
import { temmoCatalog } from "@/lib/a2ui-catalog";
import { OptionPicker } from "./option-picker";
import { ButtonImpl, ChipImpl, TextFieldImpl } from "./controls";
import { ScriptImpl } from "./script";

const catalog = temmoCatalog([OptionPicker, ButtonImpl, TextFieldImpl, ChipImpl, ScriptImpl]);

// Builds the surface from its operations; a protocol error throws, so the boundary shows the card.
export default function Rendered({ id, operations, submit }) {
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const surface = useMemo(() => {
    const processor = new MessageProcessor([catalog], userAction => submitRef.current?.({ forwardedProps: { a2uiAction: { userAction } } }));
    const errors = processor.processMessagesWithErrors(operations);
    if (errors.length) throw new Error(errors[0].error.message);
    const built = processor.model.surfacesMap.get(id);
    if (!built) throw new Error("A2UI surface " + id + " was not created");
    return built;
  }, [id, operations]);
  return <A2uiSurface surface={surface}/>;
}
