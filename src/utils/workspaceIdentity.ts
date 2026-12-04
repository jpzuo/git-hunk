/** Windows paths are case insensitive; Unix paths retain their case. */
export function workspaceIdentity(path: string): string {
  let normalized = path.replace(/\\/g, "/").replace(/\/$/, "");
  if (/^[a-z]:\//i.test(normalized) || normalized.startsWith("//"))
    normalized = normalized.toLowerCase();
  return normalized || "/";
}

export function sameWorkspace(a: string, b: string): boolean {
  return workspaceIdentity(a) === workspaceIdentity(b);
}

export class WorkspaceSession {
  private path: string | null = null;
  private generation = 0;

  activate(path: string | null) {
    const identity = path === null ? null : workspaceIdentity(path);
    if (identity !== this.path) {
      this.path = identity;
      this.generation++;
    }
  }

  capture(path: string | null) {
    const generation = this.generation;
    const identity = path === null ? null : workspaceIdentity(path);
    return () =>
      identity !== null &&
      this.path === identity &&
      this.generation === generation;
  }
}
