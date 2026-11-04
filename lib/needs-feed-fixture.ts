// Test helper: the needs.json a factory would write while it lists every decision of a board.json as open.
export function listedNeedsFeed(boardContent: string): string {
  const { decisions = [] } = JSON.parse(boardContent) as {
    decisions?: { id: string; needs?: { ref: string } }[];
  };
  return JSON.stringify({ items: decisions.map((d) => ({ id: d.needs ? `lead:${d.needs.ref}` : `board:${d.id}` })) });
}

/** The files API of a fake board host: board reads go to `read`, needs.json is answered uncounted. */
export function fakeFiles<A extends { path: string }>(read: (args: A) => unknown, boardContent: () => string, feed: () => string | null = () => null) {
  return {
    read: (args: A) => {
      if (!args.path.endsWith("/needs.json")) return read(args);
      const content = feed() ?? listedNeedsFeed(boardContent());
      return Promise.resolve({ path: args.path, content, contentEncoding: "utf8" as const, sha256: content, sizeBytes: content.length });
    },
  };
}
