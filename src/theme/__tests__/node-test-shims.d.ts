/**
 * 项目未引入 @types/node；这里只为读取色板的单元测试声明用到的最小 Node API。
 * 运行环境由 Vitest 提供，不参与生产构建。
 */
declare const process: { cwd(): string };

declare module "node:fs" {
  export function readFileSync(path: string, encoding: string): string;
}

declare module "node:path" {
  export function resolve(...parts: string[]): string;
}
