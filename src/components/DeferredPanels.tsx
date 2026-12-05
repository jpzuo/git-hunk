import { lazy, Suspense, type ComponentProps } from "react";

const loading = <div className="p-3 text-xs text-[#858585]">正在加载…</div>;
const PullDialogView = lazy(() => import("./PullDialog").then(module => ({ default: module.PullDialog })));
const PushDialogView = lazy(() => import("./PushDialog").then(module => ({ default: module.PushDialog })));
export function PullDialog(props: ComponentProps<typeof import("./PullDialog").PullDialog>) {
  return <Suspense fallback={null}><PullDialogView {...props} /></Suspense>;
}
export function PushDialog(props: ComponentProps<typeof import("./PushDialog").PushDialog>) {
  return <Suspense fallback={null}><PushDialogView {...props} /></Suspense>;
}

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

const CreateWorktreeDialogView = lazy(() => import("./CreateWorktreeDialog").then(module => ({ default: module.CreateWorktreeDialog })));
const MergeBranchDialogView = lazy(() => import("./MergeBranchDialog").then(module => ({ default: module.MergeBranchDialog })));
export function MergeBranchDialog(props: ComponentProps<typeof import("./MergeBranchDialog").MergeBranchDialog>) {
  return <Suspense fallback={null}><MergeBranchDialogView {...props} /></Suspense>;
}
export function CreateWorktreeDialog(props: ComponentProps<typeof import("./CreateWorktreeDialog").CreateWorktreeDialog>) {
  return <Suspense fallback={null}><CreateWorktreeDialogView {...props} /></Suspense>;
}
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
