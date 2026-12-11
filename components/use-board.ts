import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSdk } from "@get-bb/plugin-sdk/app";
import { parseBoard, parseNeedsFeed, withNeedsFeed, type Board } from "@/lib/board";
import { POLL_INTERVAL_MS } from "@/lib/config";
import { parseLoops, type LoopsFile } from "@/lib/loops";

export interface BoardState {
  board: Board | null;
  /** Set when the latest read or parse failed; the last good board stays shown. */
  error: string | null;
  loading: boolean;
  refresh(): void;
}

function decode(content: string, encoding: "base64" | "utf8"): string {
  if (encoding === "utf8") return content;
  const bytes = Uint8Array.from(atob(content), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface StateFile<T> {
  value: T | null;
  /** Set when the latest read or parse failed; the last good value stays shown. */
  error: string | null;
  loading: boolean;
  refresh(): void;
}

/**
 * Polls files on a host through bb's file API and parses them together. Reads are
 * gated on the files' sha, pause while the tab is hidden, and abort when superseded.
 * `parse` must not change between renders; `failure` prefixes a read error.
 */
export function useStateFile<T>(
  hostId: string,
  paths: readonly string[],
  parse: (contents: string[]) => ParseResult<T>,
  failure: string,
  enabled = true,
): StateFile<T> {
  const sdk = useSdk();
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(enabled);
  const lastSha = useRef<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    if (!enabled) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    Promise.all(paths.map((path) => sdk.files.read({ hostId, path, signal: controller.signal })))
      .then((files) => {
        if (controller.signal.aborted) return;
        const sha = files.map((file) => file.sha256).join(":");
        if (sha !== lastSha.current) {
          const parsed = parse(files.map((file) => decode(file.content, file.contentEncoding)));
          if (parsed.ok) {
            lastSha.current = sha;
            setValue(parsed.value);
            setError(null);
          } else {
            setError(parsed.error);
          }
        } else {
          setError(null);
        }
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(`${failure}: ${message(cause)}`);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
  }, [sdk, hostId, paths, parse, failure, enabled]);

  useEffect(() => {
    if (!enabled) return;
    // A different file: never leave the old one clickable while the new one loads.
    lastSha.current = null;
    setValue(null);
    setError(null);
    setLoading(true);
    refresh();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") refresh();
    }, POLL_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      inFlight.current?.abort();
    };
  }, [refresh, enabled]);

  return { value, error, loading, refresh };
}

function parseBoardFiles([boardContent, needsContent]: string[]): ParseResult<Board> {
  const parsed = parseBoard(boardContent!);
  if (!parsed.ok) return parsed;
  const needs = parseNeedsFeed(needsContent!);
  return needs.ok ? { ok: true, value: withNeedsFeed(parsed.board, needs.ids) } : needs;
}

/** Polls board.json and the needs feed beside it on the board host. */
export function useBoard(hostId: string, path: string): BoardState {
  const paths = useMemo(() => [path, `${path.slice(0, path.lastIndexOf("/") + 1)}needs.json`], [path]);
  const { value, error, loading, refresh } = useStateFile(hostId, paths, parseBoardFiles, "Can't read the board");
  return { board: value, error, loading, refresh };
}

/** Polls loops.json beside the board; off (no reads) unless `enabled`. */
export function useLoops(hostId: string, boardPath: string, enabled: boolean): StateFile<LoopsFile> {
  const paths = useMemo(() => [`${boardPath.slice(0, boardPath.lastIndexOf("/") + 1)}loops.json`], [boardPath]);
  return useStateFile(hostId, paths, parseLoopsFile, "Can't read loops.json", enabled);
}

function parseLoopsFile([content]: string[]): ParseResult<LoopsFile> {
  return parseLoops(content!);
}

/** A clock that re-renders the "updated N min ago" label. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
