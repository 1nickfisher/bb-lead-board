// Window shortcuts (Cmd+1..9, the arrow keys, Cmd+B) belong to the one mounted board that contains the key event's
// target. A key pressed outside every board is ignored: no board acts on it, whichever was used last (TYP-9146).
interface MountedBoard {
  token: symbol;
  root: HTMLElement;
}

const boards: MountedBoard[] = [];

/** Register a mounted board's root element; returns the unregister function. */
export function registerBoard(token: symbol, root: HTMLElement): () => void {
  boards.push({ token, root });
  return () => {
    const at = boards.findIndex((board) => board.token === token);
    if (at >= 0) boards.splice(at, 1);
  };
}

/** Whether the key event started inside this board, which alone then handles it. */
export function ownsShortcut(token: symbol, event: KeyboardEvent): boolean {
  const target = event.target instanceof Node ? event.target : null;
  const board = boards.find((entry) => entry.token === token);
  return target !== null && board !== undefined && board.root.contains(target);
}
