import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/styles/tokens.css";
import "../src/styles/base.css";
import "../src/styles/typography.css";
import "../src/styles/components.css";
import { parseUnifiedDiff } from "@tarness/review";
import { Badge } from "../src/ui/Badge";
import { Button } from "../src/ui/Button";
import { DiffViewer } from "../src/ui/DiffViewer";
import { EmptyState } from "../src/ui/EmptyState";
import { Field } from "../src/ui/Field";
import { IconButton } from "../src/ui/IconButton";
import { PanelFrame } from "../src/ui/PanelFrame";
import { Tabs } from "../src/ui/Tabs";
import { Toggle } from "../src/ui/Toggle";
import { PatchView } from "../src/ui/PatchView";

const PATCH = [
  "diff --git a/apps/workbench-renderer/src/git/PatchView.tsx b/apps/workbench-renderer/src/ui/PatchView.tsx",
  "index 4a1b2c3..9f8e7d6 100644",
  "--- a/apps/workbench-renderer/src/ui/PatchView.tsx",
  "+++ b/apps/workbench-renderer/src/ui/PatchView.tsx",
  "@@ -1,9 +1,11 @@",
  ' import { useMemo } from "react";',
  "-type PatchRow = ChangesDiffLine | { kind: \"header\"; text: string };",
  "+import { parseUnifiedDiff, type DiffReport } from \"@tarness/review\";",
  "+import { DiffLine, type ChangesDiffLine } from \"../conversation/ChangesPanel\";",
  " ",
  "+type PatchRow = ChangesDiffLine | { kind: \"header\"; text: string };",
  " ",
  "-function patchRows(patch: string): PatchRow[] {",
  "+function patchRows(patch: string): PatchRow[] {",
  " ",
  "diff --git a/packages/workbench/review/src/diff.ts b/packages/workbench/review/src/diff.ts",
  "--- a/packages/workbench/review/src/diff.ts",
  "+++ b/packages/workbench/review/src/diff.ts",
  "@@ -133,7 +133,12 @@",
  "   }",
  " ",
  "+  // `git diff` ends with a newline, and `split` turns that terminator into a",
  "+  // final empty string. Counting it makes every real patch overrun its own",
  "+  // hunk header.",
  "+  const lines = text.split('\\n')",
  "+  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()",
  "+",
  "   for (const raw of lines) {",
  "",
].join("\n");

const FRAGMENT = "@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;\n context();\n";

const report = parseUnifiedDiff(PATCH);
const annotations = [
  { id: "a1", path: "apps/workbench-renderer/src/ui/PatchView.tsx", side: "new" as const, line: 2, body: "这条 import 之后，ChangesPanel 那份就没人用了——下一刀删掉它。", createdAt: "2026-12-15T09:00:00.000Z" },
  { id: "a2", path: "packages/workbench/review/src/diff.ts", side: "new" as const, line: 136, body: "只丢末尾那一个：hunk 内的空行 git 写成单个空格，不会被吞。", createdAt: "2026-12-15T09:01:00.000Z" },
];

function Panel({ split = false }: { split?: boolean }) {
  return (
    <PanelFrame
      title="Changes"
      subtitle="2 files · +9 −4"
      actions={<Button size="small" variant="primary">Commit</Button>}
      toolbar={<><Badge tone="accent">tarness/main</Badge><Badge tone="success">clean</Badge><Badge tone="warning">2 notes</Badge></>}
    >
      <DiffViewer report={report} annotations={annotations} onAnnotate={() => undefined} split={split} />
    </PanelFrame>
  );
}

function Atoms() {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <Button>Default</Button>
        <Button variant="primary">Primary</Button>
        <Button variant="outline">Outline</Button>
        <Button variant="danger">Danger</Button>
        <Button variant="danger-solid">Delete</Button>
        <Button size="small">Small</Button>
        <Button size="large" variant="primary">Large</Button>
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        <Badge>neutral</Badge>
        <Badge tone="accent">accent</Badge>
        <Badge tone="success">success</Badge>
        <Badge tone="warning">warning</Badge>
        <Badge tone="danger">danger</Badge>
      </div>
      <div style={{ display: "flex", gap: 24 }}>
        <Field label="Worktree path" hint="Relative to the repository root" id="f1">
          {({ id }) => <input id={id} className="input" defaultValue="worktrees/feat-canvas" />}
        </Field>
        <Field label="Branch" error="Already checked out in another worktree" id="f2">
          {({ id }) => <input id={id} className="input" defaultValue="tarness/canvas" />}
        </Field>
      </div>
    </div>
  );
}

function Controls() {
  const [tab, setTab] = useState("changes");
  const [remote, setRemote] = useState(true);
  const [annotate, setAnnotate] = useState(false);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <Tabs
        label="Repository views"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "changes", label: "Changes", badge: 4 },
          { id: "history", label: "History" },
          { id: "review", label: "Review", badge: 2 },
          { id: "bots", label: "Bots", disabled: true },
        ]}
      />
      <div style={{ display: "flex", gap: 24, alignItems: "center" }}>
        <Toggle checked={remote} onCheckedChange={setRemote} label="Run in the remote worktree" />
        <Toggle checked={annotate} onCheckedChange={setAnnotate} label="Annotate on click" />
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
        <IconButton label="Refresh changes" icon="refresh" />
        <IconButton label="New file" icon="file-plus" />
        <IconButton label="Open terminal" icon="terminal" variant="outline" />
        <IconButton label="Delete worktree" icon="x" variant="danger" />
        <IconButton label="Small" icon="settings" size="small" />
        <IconButton label="Disabled" icon="settings" disabled />
      </div>
    </div>
  );
}

function Frames() {
  return (
    <div className="gallery-panel" style={{ height: "auto" }}>
      <PanelFrame
        title="Git"
        subtitle="tarness/main · 4 changes"
        actions={<><IconButton label="Fetch" icon="refresh" /><IconButton label="Terminal" icon="terminal" /><Button size="small" variant="primary">Commit</Button></>}
        toolbar={<Tabs label="Git views" value="changes" onChange={() => undefined} tabs={[{ id: "changes", label: "Changes", badge: 4 }, { id: "graph", label: "Graph" }, { id: "pr", label: "Pull requests" }]} />}
      >
        <div style={{ padding: 12, color: "var(--text-3)", fontSize: 12 }}>body</div>
      </PanelFrame>
    </div>
  );
}

function Empty() {
  return <EmptyState title="No changes in this worktree" hint="Stage a file to see the patch here." action={<Button size="small">Refresh</Button>} />;
}

function App() {
  return (
    <section className="gallery">
      <h1>Tarness · 统一组件层</h1>
      <h2>原子</h2>
      <Atoms />
      <h2>原子 · 控件</h2>
      <Controls />
      <h2>面板骨架 + 控件</h2>
      <Frames />
      <h2>面板骨架 + Diff 层</h2>
      <div className="gallery-row">
        <div className="gallery-panel"><Panel /></div>
        <div className="gallery-panel gallery-panel--narrow"><PanelFrame title="Review" subtitle="0 notes" empty={<Empty />} /></div>
      </div>
      <h2>面板骨架 + Diff 层 · 双栏</h2>
      <div className="gallery-panel"><Panel split /></div>
      <h2>片段补丁（无 diff --git 头）</h2>
      <div className="gallery-panel gallery-panel--narrow"><PanelFrame title="Fragment" subtitle="hunksOnly()"><PatchView patch={FRAGMENT} /></PanelFrame></div>
    </section>
  );
}

const theme = location.hash.replace("#", "") === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;

createRoot(document.getElementById("root")!).render(<App />);
