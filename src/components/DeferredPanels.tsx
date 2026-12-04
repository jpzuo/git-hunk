import { lazy, Suspense, type ComponentProps } from "react";

const loading = <div className="p-3 text-xs text-[#858585]">正在加载…</div>;

const SideBySideDiffView = lazy(() =>
  import("./SideBySideDiff").then((module) => ({
    default: module.SideBySideDiff,
  })),
);
export function SideBySideDiff(
  props: ComponentProps<typeof import("./SideBySideDiff").SideBySideDiff>,
) {
  return (
    <Suspense fallback={loading}>
      <SideBySideDiffView {...props} />
    </Suspense>
  );
}

const CommitGraphView = lazy(() =>
  import("./CommitGraph").then((module) => ({ default: module.CommitGraph })),
);
export function CommitGraph(
  props: ComponentProps<typeof import("./CommitGraph").CommitGraph>,
) {
  return (
    <Suspense fallback={loading}>
      <CommitGraphView {...props} />
    </Suspense>
  );
}

const BranchQuickPickView = lazy(() =>
  import("./BranchQuickPick").then((module) => ({
    default: module.BranchQuickPick,
  })),
);
export function BranchQuickPick(
  props: ComponentProps<typeof import("./BranchQuickPick").BranchQuickPick>,
) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <BranchQuickPickView {...props} />
    </Suspense>
  );
}

const RepositoriesPanelView = lazy(() =>
  import("./RepositoriesPanel").then((module) => ({
    default: module.RepositoriesPanel,
  })),
);
export function RepositoriesPanel(
  props: ComponentProps<typeof import("./RepositoriesPanel").RepositoriesPanel>,
) {
  return (
    <Suspense fallback={loading}>
      <RepositoriesPanelView {...props} />
    </Suspense>
  );
}

const ScriptsPanelView = lazy(() =>
  import("./ScriptsPanel").then((module) => ({ default: module.ScriptsPanel })),
);
export function ScriptsPanel(
  props: ComponentProps<typeof import("./ScriptsPanel").ScriptsPanel>,
) {
  return (
    <Suspense fallback={loading}>
      <ScriptsPanelView {...props} />
    </Suspense>
  );
}

const ScriptRunnerConsoleView = lazy(() =>
  import("./ScriptRunnerConsole").then((module) => ({
    default: module.ScriptRunnerConsole,
  })),
);
export function ScriptRunnerConsole(
  props: ComponentProps<
    typeof import("./ScriptRunnerConsole").ScriptRunnerConsole
  >,
) {
  return (
    <Suspense fallback={loading}>
      <ScriptRunnerConsoleView {...props} />
    </Suspense>
  );
}

const StashReviewPageView = lazy(() =>
  import("./StashReviewPage").then((module) => ({
    default: module.StashReviewPage,
  })),
);
export function StashReviewPage(
  props: ComponentProps<typeof import("./StashReviewPage").StashReviewPage>,
) {
  return (
    <Suspense fallback={loading}>
      <StashReviewPageView {...props} />
    </Suspense>
  );
}

const UpdateDialogView = lazy(() =>
  import("./UpdateDialog").then((module) => ({ default: module.UpdateDialog })),
);
export function UpdateDialog(
  props: ComponentProps<typeof import("./UpdateDialog").UpdateDialog>,
) {
  return (
    <Suspense fallback={null}>
      <UpdateDialogView {...props} />
    </Suspense>
  );
}
