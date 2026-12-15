import { describe, expect, it } from "vitest";
import { editDiffRows } from "./toolMeta";

describe("editDiffRows", () => {
  it("keeps native numbered rows and blanks the side that does not exist", () => {
    const rows = editDiffRows([
      ["+", "12", "12", "added"],
      ["-", "3", "3", "removed"],
      [" ", "4", "5", "context"],
    ]);

    expect(rows).toEqual([
      { mark: "+", oldLn: "", newLn: "12", text: "added" },
      { mark: "-", oldLn: "3", newLn: "", text: "removed" },
      { mark: " ", oldLn: "4", newLn: "5", text: "context" },
    ]);
  });

  it("ignores entries in the row array that are not rows", () => {
    expect(editDiffRows([1, null, ["+", "", "1", "x"]] as never)).toEqual([
      { mark: "+", oldLn: "", newLn: "1", text: "x" },
    ]);
  });

  it("numbers a unified patch from its hunk header", () => {
    const rows = editDiffRows("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c");

    expect(rows).toEqual([
      { mark: " ", oldLn: "1", newLn: "1", text: "a" },
      { mark: "-", oldLn: "2", newLn: "", text: "b" },
      { mark: "+", oldLn: "", newLn: "2", text: "B" },
      { mark: " ", oldLn: "3", newLn: "3", text: "c" },
    ]);
  });

  it("keeps the last line of a patch that ends with a newline", () => {
    // The shared parser used to stop one line early on every real patch, which is
    // every patch git produces; this is the regression that guards the swap.
    const rows = editDiffRows("@@ -1,2 +1,2 @@\n a\n+b\n");

    expect(rows.map((row) => row.text)).toEqual(["a", "b"]);
  });

  it("skips the git preamble and the no-newline marker", () => {
    const rows = editDiffRows(
      "diff --git a/x b/x\nindex 111..222 100644\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b",
    );

    expect(rows).toEqual([
      { mark: "-", oldLn: "1", newLn: "", text: "a" },
      { mark: "+", oldLn: "", newLn: "1", text: "b" },
    ]);
  });

  it("still reads the numbered body format an AST edit prints", () => {
    const rows = editDiffRows("+ 12│const x = 1\n- 13│const y = 2");

    expect(rows).toEqual([
      { mark: "+", oldLn: "", newLn: "12", text: "const x = 1" },
      { mark: "-", oldLn: "13", newLn: "", text: "const y = 2" },
    ]);
  });

  it("falls back to a permissive read when the patch is malformed", () => {
    expect(() => editDiffRows("@@ -1,3 +1,3 @@\n??")).not.toThrow();
    expect(editDiffRows("@@ -1,3 +1,3 @@\n??")).toEqual([{ mark: " ", oldLn: "", newLn: "", text: "??" }]);
  });

  it("returns nothing for an absent diff", () => {
    expect(editDiffRows(undefined)).toEqual([]);
    expect(editDiffRows("")).toEqual([]);
  });
});