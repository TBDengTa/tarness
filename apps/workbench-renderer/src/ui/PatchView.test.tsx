import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n";
import { DiffDisplayMode } from "../conversation/ChangesPanel";
import { PatchView } from "./PatchView";

afterEach(cleanup);

const PATCH =
  "diff --git a/sample.ts b/sample.ts\n--- a/sample.ts\n+++ b/sample.ts\n@@ -7,2 +7,3 @@\n unchanged\n-old\n+new\n+++content\n\\ No newline at end of file\n@@ -20 +21 @@\n-last\n+latest\n";

function row(text: string): HTMLElement {
  return screen.getByText(text).closest(".tarness-diff-row") as HTMLElement;
}

function gutters(element: HTMLElement): string[] {
  return [...element.querySelectorAll(".tarness-diff-gutter")].map(node => node.textContent ?? "");
}

describe("PatchView", () => {
  it("draws patch text through the diff renderer and flips it to two columns", () => {
    function Preview() {
      const [split, setSplit] = useState(false);
      return (
        <I18nProvider forcedLanguage="en">
          <DiffDisplayMode split={split} onSplit={setSplit} />
          <PatchView patch={PATCH} split={split} />
        </I18nProvider>
      );
    }
    const { container } = render(<Preview />);

    expect(gutters(row("old"))).toEqual(["8", ""]);
    expect(gutters(row("++content"))).toEqual(["", "9"]);
    expect(gutters(row("latest"))).toEqual(["", "21"]);
    expect(container.querySelector(".tarness-diff--split")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Split Diff" }));
    expect(screen.getByRole("radio", { name: "Split Diff" }).getAttribute("aria-checked")).toBe("true");
    expect(container.querySelector(".tarness-diff--split")).not.toBeNull();
    // Both halves of the deletion, then both halves of the addition.
    expect(row("old").querySelectorAll(".tarness-diff-cell")).toHaveLength(2);
    expect(row("old").querySelector('.tarness-diff-cell[data-side="new"] .tarness-diff-text')?.textContent).toBe("\u00a0");
    expect(screen.getAllByText("unchanged")).toHaveLength(2);

    fireEvent.click(screen.getByRole("radio", { name: "Unified Diff" }));
    expect(screen.getAllByText("unchanged")).toHaveLength(1);
    expect(container.querySelector(".tarness-diff--split")).toBeNull();
  });

  it("keeps old and new line numbers aligned across an empty context line", () => {
    render(
      <I18nProvider forcedLanguage="en">
        <PatchView patch={"@@ -10,3 +10,3 @@\n before\n\n-old\n+new\n"} />
      </I18nProvider>,
    );
    expect(gutters(row("old"))).toEqual(["12", ""]);
    expect(gutters(row("new"))).toEqual(["", "12"]);
  });

  it("keeps one file region per file when patches are concatenated", () => {
    const patch =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n" +
      "diff --git a/b.ts b/b.ts\n--- a/b.ts\n+++ b/b.ts\n@@ -1 +1 @@\n-x\n+y\n";
    const { container } = render(
      <I18nProvider forcedLanguage="en">
        <PatchView patch={patch} />
      </I18nProvider>,
    );
    const files = [...container.querySelectorAll(".tarness-diff-file")];
    expect(files.map(node => node.getAttribute("aria-label"))).toEqual(["a.ts", "b.ts"]);
    expect(gutters(row("y"))).toEqual(["", "1"]);
  });

  it("drops the empty header a headerless fragment would otherwise draw", () => {
    const { container } = render(
      <I18nProvider forcedLanguage="en">
        <PatchView patch={"@@ -1,1 +1,1 @@\n-a\n+b\n"} />
      </I18nProvider>,
    );
    // A fragment has no path; a header bar with nothing in it is worse than none.
    expect(container.querySelector(".tarness-diff-file")).not.toBeNull();
    expect(container.querySelector(".tarness-diff-file-head")).toBeNull();
    expect(container.querySelector(".tarness-diff-hunk-head")?.textContent).toBe("@@ -1,1 +1,1 @@");
  });

  it("falls back to the raw text instead of throwing on a patch it cannot address", () => {
    const overrunning = "@@ -1,1 +1,1 @@\n-only\n+one\n+two\n+three\n";
    const { container } = render(
      <I18nProvider forcedLanguage="en">
        <PatchView patch={overrunning} />
      </I18nProvider>,
    );
    expect(container.querySelector(".tarness-diff-raw")?.textContent).toBe(overrunning);
    expect(container.querySelector(".tarness-diff")).toBeNull();
  });
});
