/**
 * 查找请求桥。
 *
 * 查找框（`FindWidget`）的开关与查询词由渲染它的编辑器组件自己持有，
 * 命令层无法直接拿到。这里提供一个极小的注册表：编辑器挂载时登记自己的
 * 打开函数，命令层通过 `requestFind` 请求打开，避免伪造 KeyboardEvent。
 */

export type FindRequestHandler = (query?: string) => void;

let handler: FindRequestHandler | null = null;

export function registerFindHandler(next: FindRequestHandler | null): void {
  handler = next;
}

export function requestFind(query?: string): void {
  if (handler) {
    handler(query);
    return;
  }
  // 没有任何编辑器挂载时，退回一次真实的快捷键派发，交给组件自身的监听处理。
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
}