import type { PrinterState } from "./types";

export type PrinterActionName = "start" | "pause" | "resume" | "cancel";
export type PrinterEvent = PrinterActionName | "finish" | "failure" | "reset";

const ALLOWED: Record<PrinterState, readonly PrinterActionName[]> = {
  offline: [],
  idle: ["start"],
  printing: ["pause", "cancel"],
  paused: ["resume", "cancel"],
  error: ["cancel"],
  unknown: [],
};

export function canPerform(state: PrinterState, action: PrinterActionName): boolean {
  return ALLOWED[state].includes(action);
}

export function reducePrinterState(state: PrinterState, event: PrinterEvent): PrinterState {
  switch (event) {
    case "start":
      return state === "idle" ? "printing" : state;
    case "pause":
      return state === "printing" ? "paused" : state;
    case "resume":
      return state === "paused" ? "printing" : state;
    case "cancel":
      return state === "printing" || state === "paused" || state === "error" ? "idle" : state;
    case "finish":
      return state === "printing" || state === "paused" ? "idle" : state;
    case "failure":
      return state === "offline" ? state : "error";
    case "reset":
      return "idle";
    default:
      return state;
  }
}
