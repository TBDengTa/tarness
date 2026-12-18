import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@tarness/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { SkillsharePane } from "./SkillsharePane";

afterEach(() => { cleanup(); localStorage.clear(); });

function renderPreview() {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { query: vi.fn(), command: vi.fn() } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <SkillsharePane client={client} available={false} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  return client;
}

it("demo install requires script review and never performs Host or registry mutations", async () => {
  const client = renderPreview();
  fireEvent.change(screen.getByLabelText("安装包（空格分隔，留空恢复 manifest / lock）"), { target: { value: "@studio/service-review" } });
  fireEvent.click(screen.getByRole("button", { name: "检查安装请求" }));
  await screen.findByLabelText("Skillshare 确认单");
  expect(screen.getByRole("button", { name: "确认执行此请求" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByLabelText("已检查并接受这些包含脚本的文件"));
  fireEvent.click(screen.getByRole("button", { name: "确认执行此请求" }));
  await screen.findByText("演示操作已完成；没有写入本机或注册表。");
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});

it("switches between DSH market and ClawHub without mixing results or showing emoji", async () => {
  renderPreview();
  await screen.findByText("Pdf Toolkit");
  expect(screen.getAllByText("DSH 市场").length).toBeGreaterThan(0);
  expect(screen.getAllByText("内置技能").length).toBeGreaterThan(0);
  expect(screen.getByText("办公套件")).toBeTruthy();
  expect(document.body.textContent ?? "").not.toMatch(/\p{Extended_Pictographic}/u);

  fireEvent.click(screen.getByRole("tab", { name: /ClawHub/ }));
  await screen.findByText("Service Review");
  expect(screen.queryByText("Pdf Toolkit")).toBeNull();
  expect(screen.getByText("184 次下载")).toBeTruthy();
  expect(screen.queryByText("内置技能")).toBeNull();
  expect(localStorage.getItem("tarness.skillshare.source")).toBe("clawhub");
  expect(document.body.textContent ?? "").not.toMatch(/\p{Extended_Pictographic}/u);

  fireEvent.click(screen.getByRole("button", { name: "查看 / 安装" }));
  await screen.findByText(/ClawHub 社区技能/);
  expect(screen.getByText("scripts/check.sh")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "安装到当前用户" }));
  const review = await screen.findByLabelText("Skillshare 确认单");
  expect(review.textContent).toContain("ClawHub");
  expect(review.textContent).toContain("@studio/service-review");
});

it("shows DSH package details with bundled provenance and SKILL.md preview", async () => {
  renderPreview();
  await screen.findByText("Pdf Toolkit");
  fireEvent.click(screen.getAllByRole("button", { name: "查看 / 安装" })[0]!);
  await screen.findAllByText("SKILL.md");
  expect(screen.getByText(/DSH 内置精选技能/)).toBeTruthy();
  expect(screen.getByText(/先确认输入文件数量/)).toBeTruthy();
  expect(screen.getByText("bundled:dsh")).toBeTruthy();
});
