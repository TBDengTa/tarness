import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { PROVIDER_ENGINE_TYPES, type StudioClient } from "@tarness/client-contract";
import type { ProviderEngineDetection } from "@tarness/studio-protocol";
import { I18nProvider } from "../../i18n";
import { selectOption } from "../../test/selectOption";
import { providerEngineNote, providerEngineOptionLabel } from "./enginePresentation";
import { ProviderEngineFields } from "./ProviderEngineFields";

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(cleanup);

const client = {} as unknown as StudioClient;

function Harness({ initialType = "", detected, onType }: {
  initialType?: string;
  detected?: ProviderEngineDetection;
  onType?: (value: string) => void;
}) {
  const [type, setType] = useState(initialType);
  const [icon, setIcon] = useState("");
  return <ProviderEngineFields
    client={client}
    preview
    id="gateway"
    type={type}
    icon={icon}
    engine={detected}
    onType={value => { setType(value); onType?.(value); }}
    onIcon={setIcon}
  />;
}

function page(language: "zh" | "en", props: { initialType?: string; detected?: ProviderEngineDetection; onType?: (value: string) => void } = {}) {
  return <I18nProvider forcedLanguage={language}><Harness {...props} /></I18nProvider>;
}

function openEngineList(label = "服务引擎／网关"): HTMLElement {
  const trigger = screen.getByLabelText(label);
  if (trigger.getAttribute("aria-expanded") !== "true") fireEvent.click(trigger);
  const list = document.getElementById(trigger.getAttribute("aria-controls") ?? "");
  if (!list) throw new Error("engine select did not open");
  return list;
}

function engineChip(): HTMLElement {
  const chip = document.querySelector<HTMLElement>(".pv-engine-chip");
  if (!chip) throw new Error("engine chip missing");
  return chip;
}

it("labels every engine with its owner and splits engines from gateways", () => {
  render(page("zh"));
  const list = openEngineList();
  const options = within(list).getAllByRole("option");
  expect(options).toHaveLength(PROVIDER_ENGINE_TYPES.length + 1);
  expect(options[0]?.textContent).toBe("自动识别");
  for (const id of PROVIDER_ENGINE_TYPES) {
    const label = providerEngineOptionLabel(id, true);
    expect(within(list).getByRole("option", { name: label }).textContent, id).toBe(label);
  }
  expect(within(list).getByRole("option", { name: "TensorRT-LLM · NVIDIA（英伟达）" })).toBeTruthy();
  expect(within(list).getByRole("option", { name: "mistral.rs · 社区项目（非 Mistral AI 官方）" })).toBeTruthy();
  expect(within(list).getByRole("option", { name: "Ollama · Ollama 公司" })).toBeTruthy();
  expect(within(list).getByRole("option", { name: "OpenRouter · OpenRouter 公司" })).toBeTruthy();
  expect(within(list).getAllByRole("group")).toHaveLength(2);
  expect(within(list).getByText("推理引擎 / 本地运行时")).toBeTruthy();
  expect(within(list).getByText("模型网关 / 聚合平台")).toBeTruthy();
});

it("finds engines by owner through the option search", () => {
  render(page("zh"));
  const list = openEngineList();
  const search = screen.getByRole("searchbox", { name: "搜索选项" });
  fireEvent.change(search, { target: { value: "NVIDIA" } });
  expect(within(list).getAllByRole("option").map(option => option.textContent)).toEqual([
    "TensorRT-LLM · NVIDIA（英伟达）",
    "Dynamo · NVIDIA（英伟达）",
  ]);
  fireEvent.change(search, { target: { value: "LMSYS" } });
  expect(within(list).getAllByRole("option").map(option => option.textContent)).toEqual(["SGLang · LMSYS Org 开源项目"]);
});

it("keeps the raw engine id while showing the owner in the trigger, chip and note across zh → en", () => {
  const onType = vi.fn();
  const view = render(page("zh", { onType }));
  selectOption(screen.getByLabelText("服务引擎／网关"), /TensorRT-LLM · NVIDIA（英伟达）/);
  expect(onType).toHaveBeenCalledWith("tensorrt-llm");
  expect(screen.getByLabelText("服务引擎／网关").textContent).toBe("TensorRT-LLM · NVIDIA（英伟达）");
  const zhChip = engineChip();
  expect(zhChip.textContent).toContain("tensorrt-llm");
  expect(zhChip.textContent).toContain("NVIDIA（英伟达）");
  expect(zhChip.textContent).toContain("显式配置");
  expect(document.querySelector(".pv-engine-owner-note")?.textContent).toBe(providerEngineNote("tensorrt-llm", true));

  view.rerender(page("en", { onType }));
  expect(screen.getByLabelText("Serving engine / gateway").textContent).toBe("TensorRT-LLM · NVIDIA");
  const enChip = engineChip();
  expect(enChip.textContent).toContain("tensorrt-llm");
  expect(enChip.textContent).toContain("NVIDIA");
  expect(enChip.textContent).toContain("Explicit configuration");
  expect(document.querySelector(".pv-engine-owner-note")?.textContent).toBe(providerEngineNote("tensorrt-llm", false));
  const enList = openEngineList("Serving engine / gateway");
  expect(within(enList).getByRole("option", { name: "mistral.rs · Community project (not official Mistral AI)" })).toBeTruthy();
  expect(within(enList).getByText("Inference engines / local runtimes")).toBeTruthy();
  expect(within(enList).getByText("Model gateways / aggregators")).toBeTruthy();
});

it("shows owner attribution for an auto-detected known engine", () => {
  render(page("zh", { detected: { type: "vllm", source: "probe-cache" } }));
  expect(screen.getByLabelText("服务引擎／网关").textContent).toBe("自动识别");
  const chip = engineChip();
  expect(chip.textContent).toContain("vllm");
  expect(chip.textContent).toContain("vLLM 开源项目（PyTorch 基金会托管）");
  expect(chip.textContent).toContain("GET 自动探测缓存");
  expect(document.querySelector(".pv-engine-owner-note")?.textContent).toBe(providerEngineNote("vllm", true));
});

it("leaves a custom explicit engine id unannotated", () => {
  render(page("zh", { initialType: "my-gateway" }));
  expect(screen.getByLabelText("服务引擎／网关").textContent).toBe("my-gateway");
  const chip = engineChip();
  expect(chip.textContent).toContain("my-gateway");
  expect(chip.textContent).toContain("显式配置");
  expect(chip.querySelector(".pv-engine-owner")).toBeNull();
  expect(document.querySelector(".pv-engine-owner-note")).toBeNull();
  const list = openEngineList();
  expect(within(list).getByRole("option", { name: "my-gateway" }).textContent).toBe("my-gateway");
});

it("leaves an unknown auto-detected engine id unannotated", () => {
  render(page("zh", { detected: { type: "my-gateway", source: "probe-cache" } }));
  const chip = engineChip();
  expect(chip.textContent).toContain("my-gateway");
  expect(chip.textContent).toContain("GET 自动探测缓存");
  expect(chip.querySelector(".pv-engine-owner")).toBeNull();
  expect(document.querySelector(".pv-engine-owner-note")).toBeNull();
});
