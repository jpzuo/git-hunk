import { describe, expect, it } from "vitest";
import { sameWorkspace, WorkspaceSession } from "../workspaceIdentity";

describe("workspace identity", () => {
  it("keeps distinct Unix repositories separate while normalizing Windows aliases", () => {
    expect(sameWorkspace("/projects/Foo", "/projects/foo")).toBe(false);
    expect(sameWorkspace("C:\\Projects\\Repo\\", "c:/projects/repo")).toBe(
      true,
    );
    expect(sameWorkspace("/projects/repo/", "/projects/repo")).toBe(true);
  });
  it("invalidates captured sessions across an A/B/A switch", () => {
    const session = new WorkspaceSession();
    session.activate("/a");
    const original = session.capture("/a");
    session.activate("/b");
    session.activate("/a");
    expect(original()).toBe(false);
    expect(session.capture("/a")()).toBe(true);
  });
});
