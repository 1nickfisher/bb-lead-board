// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, expect, it, vi } from "vitest";
import { LeadComposer } from "./components/stage-chrome";

const settings = {boardHostId:"host_test1", boardPath:"/test/board.json", leadThreadId:"thr_test1"};
afterEach(() => { cleanup(); window.history.replaceState(null, "", "/"); });

it("opens the standalone board only once on a bare startup", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const open = () => renderSlot(app.appOverlays[0]!, {}, { settings });
  expect(open().inspection.navigateCalls).toEqual([{method:"toPluginPanel",path:"board",options:{replace:true}}]);
  expect(open().inspection.navigateCalls).toEqual([]);
});

it("preserves typed text, requires explicit insertion and tags a voice draft even after edits", async () => {
  const send = vi.fn(async () => {});
  const slot = render(<LeadComposer page voice={false} onSend={send} suggestion="My request" />);
  const input = slot.getByRole("textbox") as HTMLTextAreaElement;
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "Typed" } });
  fireEvent.click(slot.getByText("Use draft"));
  expect(input.value).toEqual("Typed\nMy request");
  fireEvent.change(input, { target: { value: "Edited" } });
  fireEvent.keyDown(input, {key: "Enter", shiftKey: true});
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(input, {key: "Enter"});
  await waitFor(() => expect(input.value).toBe(""));
  expect(send).toHaveBeenCalledWith("[voice relay] Edited");
});

it("keeps Send queued by default and pushes only on the distinct action or shortcut", async () => {
  const send = vi.fn(async () => {});
  const push = vi.fn(async () => "sent" as const);
  const slot = render(<LeadComposer page voice={false} onSend={send} onPush={push} />);
  const input = slot.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "First" } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(send).toHaveBeenCalledWith("First"));
  expect(push).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "Urgent" } });
  fireEvent.click(slot.getByRole("button", { name: "Push now" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("Urgent"));
  expect(send).toHaveBeenCalledTimes(1);
  fireEvent.change(input, { target: { value: "Shortcut" } });
  fireEvent.keyDown(input, { key: "Enter", metaKey: true });
  await waitFor(() => expect(push).toHaveBeenCalledWith("Shortcut"));
});

it("keeps the draft and blocks a second send while a push is pending", async () => {
  let finish!: (delivery: "sent" | "queued") => void;
  const push = vi.fn(() => new Promise<"sent" | "queued">((resolve) => { finish = resolve; }));
  const send = vi.fn(async () => {});
  const slot = render(<LeadComposer page voice={false} onSend={send} onPush={push} />);
  const input = slot.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "Keep me" } });
  fireEvent.click(slot.getByRole("button", { name: "Push now" }));
  fireEvent.submit(slot.getByTestId("lead-composer"));
  expect(push).toHaveBeenCalledTimes(1);
  expect(send).not.toHaveBeenCalled();
  expect(input.value).toBe("Keep me");
  finish("queued");
  await waitFor(() => expect(input.value).toBe(""));
});

it("retains a draft after an unconfirmed push", async () => {
  const push = vi.fn(async () => { throw new Error("connection lost"); });
  const slot = render(<LeadComposer page voice={false} onSend={vi.fn()} onPush={push} />);
  const input = slot.getByRole("textbox") as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "Retry only after checking" } });
  fireEvent.click(slot.getByRole("button", { name: "Push now" }));
  await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
  expect(input.value).toBe("Retry only after checking");
});

it("leaves restored threads, projects, deep links and intervening navigation alone", async () => {
  const { bareHome } = await import("./app");
  const home = "https://bb.test/";
  for (const href of [home+"threads/1", home+"?project=1", home+"#draft", home+"plugins/other/board"]) {
    expect(bareHome(href, href, null, null)).toBe(false);
  }
  expect(bareHome(home, home, "thr_test", null)).toBe(false);
  expect(bareHome(home, home, null, "project_test")).toBe(false);
  expect(bareHome(home, home+"threads/1", null, null)).toBe(false);
});

it("returns to the board from the Lead header only, even with the sidebar collapsed", async () => {
  const app = await loadPluginApp(() => import("./app"));
  const action = app.threadHeaderActions.find((item) => item.id === "back-to-lead-board")!;
  const show = (threadId: string, isCompactViewport: boolean) =>
    renderSlot(action, { threadId, projectId: "proj_test", isCompactViewport }, { settings });
  const other = show("thr_other", false);
  expect(other.queryByRole("button", { name: "Back to Lead board" })).toBeNull();
  for (const compact of [false, true]) {
    const slot = show(settings.leadThreadId, compact);
    const button = slot.getByRole("button", { name: "Back to Lead board" });
    expect(button.textContent).toBe(compact ? "" : "Back to board");
    expect(slot.inspection.navigateCalls).toEqual([]);
    fireEvent.click(button);
    expect(slot.inspection.navigateCalls).toEqual([{ method: "toPluginPanel", path: "board" }]);
    slot.unmount();
  }
});
