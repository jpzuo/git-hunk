// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useRepositoryWatcher } from "./useRepositoryWatcher";
import { refreshDocuments } from "../documents/store";
const events = vi.hoisted(() => ({ handler: undefined as undefined | ((event: {payload: string}) => void) }));
vi.mock("./useTauriEvent", () => ({ useTauriEvent: (_name: string, handler: typeof events.handler) => {events.handler = handler;} }));
vi.mock("../documents/store", () => ({ refreshDocuments: vi.fn(async () => {}) }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("coalesces bursts, retains events received during requests and refreshes inactive workspaces on activation", async () => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const active = vi.fn(async () => {}), other = vi.fn(async () => {}), error = vi.fn(); const busy = {current: false};
  function Probe({workspace}: {workspace: string}) {useRepositoryWatcher(workspace, busy, active, other, error); return null;}
  const emit = (path: string) => events.handler!({payload: path});
  const tick = () => act(async () => {await vi.advanceTimersByTimeAsync(110);});
  try {
    await act(async () => {root.render(<Probe workspace="C:/repo"/>);});
    for (let i = 0; i < 10; i++) emit("C:/repo"); await tick(); expect(active).toHaveBeenCalledTimes(1);
    let release!: () => void; active.mockImplementationOnce(() => new Promise(resolve => {release = resolve;}));
    emit("C:/repo"); await tick(); emit("C:/repo"); await tick(); expect(active).toHaveBeenCalledTimes(2);
    await act(async () => {release();}); await tick(); expect(active).toHaveBeenCalledTimes(3);
    emit("C:/other"); await tick(); expect(other).toHaveBeenCalledTimes(1); expect(refreshDocuments).toHaveBeenCalledWith("C:/other");
    await act(async () => {root.render(<Probe workspace="C:/other"/>);}); await tick(); expect(active).toHaveBeenCalledTimes(4);
    busy.current = true; emit("C:/other"); await tick(); expect(active).toHaveBeenCalledTimes(4);
    busy.current = false; await tick(); expect(active).toHaveBeenCalledTimes(5); expect(error).not.toHaveBeenCalled();
  } finally {await act(async () => root.unmount());}
});

it("does not consume a pending event with a result from the previous workspace", async () => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div")); let release!: () => void;
  const first = vi.fn(() => new Promise<void>(resolve => {release = resolve;})), second = vi.fn(async () => {});
  function Probe({workspace}: {workspace: string}) {useRepositoryWatcher(workspace, {current: false}, workspace === "one" ? first : second, async () => {}, vi.fn()); return null;}
  const tick = () => act(async () => {await vi.advanceTimersByTimeAsync(110);});
  try {
    await act(async () => root.render(<Probe workspace="one"/>)); events.handler!({payload: "one"}); await tick();
    events.handler!({payload: "two"}); await act(async () => root.render(<Probe workspace="two"/>));
    await act(async () => release()); await tick(); expect(second).toHaveBeenCalledTimes(1);
    await act(async () => root.render(<Probe workspace="one"/>)); await tick(); expect(first).toHaveBeenCalledTimes(2);
    await act(async () => release());
  } finally {await act(async () => root.unmount());}
});
