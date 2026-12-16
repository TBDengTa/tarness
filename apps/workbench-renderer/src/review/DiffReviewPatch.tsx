import { useEffect, useState, type ReactNode } from "react";
import type { CommandResult, StudioClient } from "@tarness/client-contract";
import type { Annotation } from "@tarness/review";
import type { AnnotationNote, AnnotationSource } from "@tarness/studio-protocol";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { Button } from "../ui/Button";
import type { DiffAddress } from "../ui/DiffViewer";
import { PatchView } from "../ui/PatchView";
import { PromptDialog } from "../ui/PromptDialog";

export interface DiffReviewPatchProps {
  readonly client: StudioClient;
  readonly patch: string;
  readonly path: string;
  readonly split?: boolean;
  readonly zh: boolean;
  /** Where a prepared review prompt goes; omitted means the prompt is copied to the clipboard. */
  readonly onInsert?: ((text: string) => void) | undefined;
  readonly onNotice?: ((text: string) => void) | undefined;
  readonly empty?: ReactNode;
}

/**
 * Patch view with line-addressed review notes.
 *
 * The line address is validated on the Host through `review.annotate` (the
 * `@tarness/review` parser owns addresses and offsets), rendered inline by
 * `DiffViewer`, and turned into a prompt only by `annotations.prepare` so the
 * annotation prompt wording has a single owner.
 */
export function DiffReviewPatch({ client, patch, path, split, zh, onInsert, onNotice, empty }: DiffReviewPatchProps) {
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [sources, setSources] = useState<AnnotationSource[]>([]);
  const [notes, setNotes] = useState<AnnotationNote[]>([]);
  const [target, setTarget] = useState<DiffAddress | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setAnnotations([]);
    setSources([]);
    setNotes([]);
    setTarget(null);
    setError("");
  }, [patch, path]);

  const annotate = async (address: DiffAddress, body: string) => {
    setTarget(null);
    try {
      const handle = await client.command("review.annotate", {
        patch,
        path: address.path,
        side: address.side,
        line: address.line,
        body,
      });
      const result = await waitReceipt<CommandResult<"review.annotate">>(client, handle.requestId);
      setAnnotations((current) => [...current, result.annotation]);
      setSources((current) => current.some((item) => item.id === result.source.id) ? current : [...current, result.source]);
      setNotes((current) => [...current, result.note]);
      setError("");
      onNotice?.(zh ? `已标注 ${address.path}:${address.line}` : `Annotated ${address.path}:${address.line}`);
    } catch (cause) {
      const message = hostErrorMessage(cause, zh ? "该行已不在当前 Diff 中" : "That line is no longer in this diff");
      setError(message);
      onNotice?.(message);
    }
  };

  const prepare = async () => {
    if (busy || notes.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const handle = await client.command("annotations.prepare", { sources, notes, action: "review" });
      const { result } = await waitReceipt<{ result: { prompt: string; staleSources: string[] } }>(client, handle.requestId);
      if (result.staleSources.length > 0) {
        setError(zh ? "部分 Diff 已变化，标注可能已失效" : "Part of the diff changed; some notes may be stale");
      }
      if (result.prompt && onInsert) {
        onInsert(result.prompt);
        onNotice?.(zh ? "评审 Prompt 已放入输入框" : "Review prompt inserted into the composer");
      } else if (result.prompt) {
        await globalThis.navigator?.clipboard?.writeText(result.prompt);
        onNotice?.(zh ? "评审 Prompt 已生成并复制" : "Review prompt copied to the clipboard");
      }
    } catch (cause) {
      setError(hostErrorMessage(cause, zh ? "无法生成评审 Prompt" : "Could not prepare the review prompt"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {annotations.length > 0 ? (
        <div className="diff-review-bar">
          <span>{zh ? `${annotations.length} 条行级注记` : `${annotations.length} line note${annotations.length === 1 ? "" : "s"}`}</span>
          <Button variant="outline" size="small" disabled={busy} onClick={() => void prepare()}>
            {zh ? "生成评审 Prompt" : "Prepare review prompt"}
          </Button>
        </div>
      ) : null}
      {error ? <div className="diff-review-error" role="alert">{error}</div> : null}
      <PatchView patch={patch} split={split} annotations={annotations} onAnnotate={setTarget} empty={empty} />
      {target === null ? null : (
        <PromptDialog
          key={`${target.path}:${target.side}:${target.line}`}
          request={{
            title: zh ? `标注 ${target.path} 第 ${target.line} 行` : `Annotate ${target.path} line ${target.line}`,
            description: zh ? "说明这一行需要怎样修改；生成的评审 Prompt 会引用该行。" : "Describe what needs to change on this line; the review prompt will quote it.",
            confirmLabel: zh ? "添加标注" : "Add note",
            cancelLabel: zh ? "取消" : "Cancel",
            fields: [{ name: "note", label: zh ? "注记" : "Note", multiline: true, required: true }],
          }}
          onSubmit={(values) => { void annotate(target, (values.note ?? "").trim()); }}
          onCancel={() => setTarget(null)}
        />
      )}
    </>
  );
}
