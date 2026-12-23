import { lazy, Suspense, type ComponentProps } from "react";
const Preview = lazy(() =>
  import("./FilePreviewPage").then((module) => ({
    default: module.FilePreviewPage,
  })),
);
type Props = ComponentProps<typeof import("./FilePreviewPage").FilePreviewPage>;
export function FilePreviewPage(props: Props) {
  return (
    <Suspense
      fallback={
        <div className="p-4 text-xs text-vsc-gutter">正在加载文件预览…</div>
      }
    >
      <Preview {...props} />
    </Suspense>
  );
}
