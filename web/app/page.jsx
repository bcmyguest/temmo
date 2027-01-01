"use client";
import dynamic from "next/dynamic";
import { startEarly } from "./early";
import { Starting } from "./starting";

// The server draws only the start screen, so its HTML names the console's scripts and the browser fetches them at once.
const Chat = dynamic(() => import("./chat.jsx"), { loading: Starting });

startEarly();

export default function Page() {
  return <Chat/>;
}
