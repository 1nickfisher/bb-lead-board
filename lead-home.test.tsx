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
