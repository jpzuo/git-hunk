// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FIND_OPTIONS } from "../../utils/inFileSearch";
import {
  resetFileFindSessions,
  useFileFindSession,
  type FileFindSession,
} from "../useFileFindSession";

const roots = new Set<Root>();

async function mount(workspace: string | null) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.add(root);
  const slot: { current: FileFindSession | null } = { current: null };
  function Probe() {
    slot.current = useFileFindSession(workspace);
    return null;
  }
  await act(async () => {
    root.render(<Probe />);
  });
  return {
    session: () => slot.current!,
    unmount: async () => {
      roots.delete(root);
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  resetFileFindSessions();
});

afterEach(async () => {
  for (const root of [...roots]) await act(async () => root.unmount());
  roots.clear();
  document.body.replaceChildren();
  resetFileFindSessions();
});

describe("useFileFindSession", () => {
  it("keeps open state, query and options across file remounts in one workspace", async () => {
    const first = await mount("/ws");
    expect(first.session().open).toBe(false);
    expect(first.session().options).toBe(DEFAULT_FIND_OPTIONS);

    await act(async () => {
      first.session().openFind("needle");
    });
    await act(async () => {
      first.session().setOptions({
        query: "needle",
        caseSensitive: true,
        wholeWord: true,
        useRegex: true,
      });
    });
    expect(first.session().open).toBe(true);
    expect(first.session().focusNonce).toBe(1);
    await first.unmount();

    // A newly mounted file editor (App remounts with key={activeTab.id}) reads the
    // same normalized workspace session, including the open flag and all options.
    const second = await mount("/ws/");
    expect(second.session().open).toBe(true);
    expect(second.session().options).toEqual({
      query: "needle",
      caseSensitive: true,
      wholeWord: true,
      useRegex: true,
    });
    expect(second.session().focusNonce).toBe(1);

    await act(async () => {
      second.session().closeFind();
    });
    expect(second.session().open).toBe(false);
    expect(second.session().options.query).toBe("needle");
    await second.unmount();

    const third = await mount("/ws");
    expect(third.session().open).toBe(false);
    expect(third.session().options.query).toBe("needle");
    // Reopening after Esc keeps the last query instead of clearing it.
    await act(async () => {
      third.session().openFind();
    });
    expect(third.session().open).toBe(true);
    expect(third.session().options.query).toBe("needle");
    expect(third.session().focusNonce).toBe(2);
  });

  it("shares one session between mounted consumers and normalizes Windows path casing", async () => {
    const first = await mount("C:\\Repo\\");
    const second = await mount("c:/repo");

    await act(async () => {
      first.session().openFind("shared");
    });
    expect(second.session().open).toBe(true);
    expect(second.session().options.query).toBe("shared");

    await act(async () => {
      second.session().setOptions(previous => ({ ...previous, wholeWord: true }));
    });
    expect(first.session().options.wholeWord).toBe(true);

    await act(async () => {
      second.session().closeFind();
    });
    expect(first.session().open).toBe(false);
  });

  it("isolates workspaces, including a missing workspace", async () => {
    const repo = await mount("/fixture/repo");
    const other = await mount("/fixture/other");
    const none = await mount(null);

    await act(async () => {
      repo.session().openFind("needle");
    });
    await act(async () => {
      other.session().openFind("other-only");
    });
    await act(async () => {
      none.session().openFind("no-workspace");
    });

    expect(repo.session().options.query).toBe("needle");
    expect(other.session().options.query).toBe("other-only");
    expect(none.session().options.query).toBe("no-workspace");

    await act(async () => {
      repo.session().closeFind();
    });
    expect(other.session().open).toBe(true);
    expect(none.session().open).toBe(true);
    expect(other.session().options.query).toBe("other-only");
    expect(none.session().options.query).toBe("no-workspace");
  });

  it("uses fallback options only while no query exists and bumps focusNonce on every open", async () => {
    const handle = await mount("/ws");
    const fallback = {
      query: "highlight",
      caseSensitive: true,
      wholeWord: true,
      useRegex: false,
    };

    await act(async () => {
      handle.session().openFind(undefined, fallback);
    });
    expect(handle.session().options).toEqual(fallback);
    expect(handle.session().focusNonce).toBe(1);

    await act(async () => {
      handle.session().openFind();
    });
    expect(handle.session().options).toEqual(fallback);
    expect(handle.session().focusNonce).toBe(2);

    await act(async () => {
      handle.session().closeFind();
    });
    // Explicit queries (selection or command palette) win over the fallback.
    await act(async () => {
      handle.session().openFind("typed", fallback);
    });
    expect(handle.session().options.query).toBe("typed");
    expect(handle.session().focusNonce).toBe(3);

    // A non-empty query is never replaced by searchHighlight fallback.
    await act(async () => {
      handle.session().openFind(undefined, { ...fallback, query: "other" });
    });
    expect(handle.session().options.query).toBe("typed");
    expect(handle.session().focusNonce).toBe(4);

    // A blank fallback query does not overwrite a cleared query's flag state.
    await act(async () => {
      handle.session().setOptions({ ...DEFAULT_FIND_OPTIONS });
    });
    await act(async () => {
      handle.session().openFind(undefined, { ...fallback, query: "" });
    });
    expect(handle.session().options).toEqual(DEFAULT_FIND_OPTIONS);
    expect(handle.session().focusNonce).toBe(5);
  });
});
