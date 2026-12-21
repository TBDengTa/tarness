import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerApprovalPicker, normalizeApprovalMode } from "./ComposerApprovalPicker";
import { I18nProvider } from "./i18n";

afterEach(cleanup);

function renderPicker(mode: "always-ask" | "always-ask-cached" | "write" | "yolo", onChange = vi.fn()) {
  render(
    <I18nProvider forcedLanguage="zh">
      <ComposerApprovalPicker preview={false} mode={mode} disabled={false} onChange={onChange} />
    </I18nProvider>,
  );
  return onChange;
}

it("offers Review, Workspace and Full Access only", () => {
  renderPicker("always-ask");
  fireEvent.click(screen.getByRole("button", { name: "权限模式：Review" }));
  const options = screen.getAllByRole("menuitemradio");
  expect(options).toHaveLength(3);
  expect(options[0]?.textContent).toContain("Review");
  expect(options[1]?.textContent).toContain("Workspace");
  expect(options[2]?.textContent).toContain("Full Access");
  expect(screen.queryByText("Remember")).toBeNull();
});

it("reports the owner behaviour in the menu copy", () => {
  renderPicker("always-ask");
  fireEvent.click(screen.getByRole("button", { name: "权限模式：Review" }));
  expect(screen.getByText("只读操作自动允许，写入与提权命令需审批")).toBeTruthy();
  expect(screen.getByText("自动允许工作区内读写；越界写入或提权命令需审批")).toBeTruthy();
  expect(screen.getByText("完全信任：读写与执行不再询问")).toBeTruthy();
});

it("shows a legacy remember value as Review and keeps it selected", () => {
  const onChange = renderPicker("always-ask-cached");
  expect(screen.getByRole("button", { name: "权限模式：Review" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "权限模式：Review" }));
  const selected = screen.getAllByRole("menuitemradio").find(option => option.getAttribute("aria-checked") === "true");
  expect(selected?.textContent).toContain("Review");
  fireEvent.click(selected!);
  expect(onChange).not.toHaveBeenCalled();
});

it("passes the raw mode id back to the caller", () => {
  const onChange = renderPicker("always-ask");
  fireEvent.click(screen.getByRole("button", { name: "权限模式：Review" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /Full Access/ }));
  expect(onChange).toHaveBeenCalledWith("yolo");
});

it("normalizes the legacy remember mode", () => {
  expect(normalizeApprovalMode("always-ask-cached")).toBe("always-ask");
  expect(normalizeApprovalMode("write")).toBe("write");
});
