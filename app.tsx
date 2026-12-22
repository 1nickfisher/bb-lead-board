// bb-plugin-lead-board frontend: the Lead board, as a tab in a thread's side
// panel (open it beside the lead thread) and as a full page in the sidebar.
import { useEffect, useRef } from "react";
import { isReady, resolveConfig } from "@/lib/config";
import { definePluginApp, useBbContext, useBbNavigate, useSettings } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { LeadBoard, LeadBoardPage } from "@/components/lead-board";

// App overlays survive navigation. Consider only the initial bare Home route
// once per window, so opening a thread, a deep link or New thread always wins.
export function bareHome(href: string, initial: string, threadId: string | null, projectId: string | null) {
  const url = new URL(href);
  return initial === href && !threadId && !projectId && url.pathname === "/" && !url.search && !url.hash;
}

let checkedHome = false;
function LeadHome() {
  const { values, isLoading } = useSettings();
  const { threadId, projectId } = useBbContext();
  const navigate = useBbNavigate();
  const initial = useRef(window.location.href);
  useEffect(() => {
    if (checkedHome || isLoading) return;
    checkedHome = true;
    if (values?.leadHome === false || !isReady(resolveConfig(values)) ||
        !bareHome(window.location.href, initial.current, threadId, projectId)) return;
    const editing = document.activeElement;
    if (editing instanceof HTMLInputElement || editing instanceof HTMLTextAreaElement) {
      if (editing.value || editing.type === "search") return;
    } else if (editing instanceof HTMLElement && editing.isContentEditable && editing.innerText.trim()) return;
    if (document.querySelector('[role="dialog"]')) return;
    navigate.toPluginPanel("board", { replace: true });
  }, [isLoading, navigate, threadId, projectId, values]);
  return null;
}

function BackToBoard({ threadId, isCompactViewport }: { threadId: string; isCompactViewport: boolean }) {
  const { values, isLoading } = useSettings();
  const navigate = useBbNavigate();
  const config = resolveConfig(values);
  if (isLoading || !isReady(config) || threadId !== config.leadThreadId) return null;
  return (
    <Button type="button" variant="ghost" size={isCompactViewport ? "icon" : "sm"}
      aria-label="Back to Lead board" onClick={() => navigate.toPluginPanel("board")}>
      <Icon name="PanelsTopLeft" className="size-4" />
      {!isCompactViewport && "Back to board"}
    </Button>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadHeaderAction?.({
    id: "back-to-lead-board",
    title: "Lead board navigation",
    component: BackToBoard,
  });
  app.slots.experimental_appOverlay({ id: "lead-home", component: LeadHome });
  app.slots.threadPanelAction({
    id: "lead-board",
    title: "Lead board",
    icon: "ListChecks",
    component: LeadBoard,
  });
  app.slots.navPanel({
    id: "lead-board",
    title: "Lead board",
    icon: "ListChecks",
    path: "board",
    component: LeadBoardPage,
  });
});
