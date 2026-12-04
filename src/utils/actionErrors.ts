export class ActionCancelledError extends Error {
  constructor() {
    super("操作已取消");
  }
}

export class StaleWorkspaceError extends ActionCancelledError {
  constructor() {
    super();
    this.message = "工作区已切换，已忽略过期请求";
  }
}

export function isCancelledAction(error: unknown): boolean {
  return error instanceof ActionCancelledError;
}
