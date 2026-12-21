import { PROVIDER_ENGINE_TYPES } from "@tarness/client-contract";

export type ProviderEngineType = (typeof PROVIDER_ENGINE_TYPES)[number];
export type ProviderEngineGroup = "inference" | "gateway";

export interface ProviderEngineInfo {
  readonly id: ProviderEngineType;
  readonly group: ProviderEngineGroup;
  readonly name: string;
  readonly ownerZh: string;
  readonly ownerEn: string;
  readonly noteZh: string;
  readonly noteEn: string;
}

export interface ProviderEngineGroupInfo {
  readonly id: ProviderEngineGroup;
  readonly labelZh: string;
  readonly labelEn: string;
}

export const PROVIDER_ENGINE_GROUPS: readonly ProviderEngineGroupInfo[] = [
  { id: "inference", labelZh: "推理引擎 / 本地运行时", labelEn: "Inference engines / local runtimes" },
  { id: "gateway", labelZh: "模型网关 / 聚合平台", labelEn: "Model gateways / aggregators" },
];

/**
 * Display names and owners for every selectable serving engine / gateway.
 * The Record keyed by ProviderEngineType keeps this table exhaustive: adding a
 * value to PROVIDER_ENGINE_TYPES without annotating it here fails typecheck.
 * These are brand/maintainer labels, not a legal ownership claim.
 */
export const PROVIDER_ENGINE_INFO: Readonly<Record<ProviderEngineType, ProviderEngineInfo>> = {
  vllm: {
    id: "vllm",
    group: "inference",
    name: "vLLM",
    ownerZh: "vLLM 开源项目（PyTorch 基金会托管）",
    ownerEn: "vLLM OSS project (PyTorch Foundation)",
    noteZh: "vLLM 由 vLLM 开源项目维护，托管于 PyTorch 基金会，源自 UC Berkeley Sky Computing Lab。",
    noteEn: "vLLM is maintained by the vLLM open-source project under the PyTorch Foundation, originating from UC Berkeley's Sky Computing Lab.",
  },
  sglang: {
    id: "sglang",
    group: "inference",
    name: "SGLang",
    ownerZh: "LMSYS Org 开源项目",
    ownerEn: "LMSYS Org OSS project",
    noteZh: "SGLang 是 LMSYS Org 的开源项目，由加州大学伯克利分校团队发起。",
    noteEn: "SGLang is an open-source project of LMSYS Org, started by researchers at UC Berkeley.",
  },
  "tensorrt-llm": {
    id: "tensorrt-llm",
    group: "inference",
    name: "TensorRT-LLM",
    ownerZh: "NVIDIA（英伟达）",
    ownerEn: "NVIDIA",
    noteZh: "TensorRT-LLM 是 NVIDIA（英伟达）的官方推理引擎。",
    noteEn: "TensorRT-LLM is NVIDIA's official inference engine.",
  },
  dynamo: {
    id: "dynamo",
    group: "inference",
    name: "Dynamo",
    ownerZh: "NVIDIA（英伟达）",
    ownerEn: "NVIDIA",
    noteZh: "Dynamo 是 NVIDIA（英伟达）推出的推理编排框架（NVIDIA Dynamo）。",
    noteEn: "Dynamo is NVIDIA's inference orchestration framework (NVIDIA Dynamo).",
  },
  lmdeploy: {
    id: "lmdeploy",
    group: "inference",
    name: "LMDeploy",
    ownerZh: "上海人工智能实验室（InternLM）",
    ownerEn: "Shanghai AI Laboratory (InternLM)",
    noteZh: "LMDeploy 是上海人工智能实验室（InternLM 团队）开源的推理部署工具。",
    noteEn: "LMDeploy is an open-source inference and deployment toolkit from Shanghai AI Laboratory's InternLM team.",
  },
  "mlx-lm": {
    id: "mlx-lm",
    group: "inference",
    name: "MLX-LM",
    ownerZh: "Apple（苹果）",
    ownerEn: "Apple",
    noteZh: "MLX-LM 是 Apple（苹果）基于 MLX 框架提供的开源推理工具。",
    noteEn: "MLX-LM is Apple's open-source inference toolkit built on the MLX framework.",
  },
  "mistral.rs": {
    id: "mistral.rs",
    group: "inference",
    name: "mistral.rs",
    ownerZh: "社区项目（非 Mistral AI 官方）",
    ownerEn: "Community project (not official Mistral AI)",
    noteZh: "mistral.rs 是由 Eric Buehler 维护的社区 Rust 推理引擎，并非 Mistral AI 官方产品。",
    noteEn: "mistral.rs is a community Rust inference engine maintained by Eric Buehler; it is not an official Mistral AI product.",
  },
  tabbyapi: {
    id: "tabbyapi",
    group: "inference",
    name: "TabbyAPI",
    ownerZh: "TheRoyalLab 社区",
    ownerEn: "TheRoyalLab community",
    noteZh: "TabbyAPI 由 TheRoyalLab 社区维护，是基于 ExLlamaV2 的 API 服务。",
    noteEn: "TabbyAPI is maintained by the TheRoyalLab community and serves models via ExLlamaV2.",
  },
  koboldcpp: {
    id: "koboldcpp",
    group: "inference",
    name: "KoboldCpp",
    ownerZh: "LostRuins 社区",
    ownerEn: "LostRuins community",
    noteZh: "KoboldCpp 是 LostRuins 社区维护的本地运行工具，基于 llama.cpp。",
    noteEn: "KoboldCpp is a local runtime maintained by the LostRuins community, built on llama.cpp.",
  },
  localai: {
    id: "localai",
    group: "inference",
    name: "LocalAI",
    ownerZh: "LocalAI 社区",
    ownerEn: "LocalAI community",
    noteZh: "LocalAI 是由 Ettore Di Giacinto 创建的社区开源项目。",
    noteEn: "LocalAI is a community-driven open-source project created by Ettore Di Giacinto.",
  },
  xinference: {
    id: "xinference",
    group: "inference",
    name: "Xinference",
    ownerZh: "Xorbits（Xorbits Inference）",
    ownerEn: "Xorbits (Xorbits Inference)",
    noteZh: "Xinference 是 Xorbits 开源的模型推理平台（Xorbits Inference）。",
    noteEn: "Xinference is Xorbits' open-source model inference platform (Xorbits Inference).",
  },
  "llama.cpp": {
    id: "llama.cpp",
    group: "inference",
    name: "llama.cpp",
    ownerZh: "ggml-org 开源项目",
    ownerEn: "ggml-org OSS project",
    noteZh: "llama.cpp 是 ggml-org 维护的开源项目，由 Georgi Gerganov 发起。",
    noteEn: "llama.cpp is an open-source project maintained by ggml-org and started by Georgi Gerganov.",
  },
  "lm-studio": {
    id: "lm-studio",
    group: "inference",
    name: "LM Studio",
    ownerZh: "Element Labs",
    ownerEn: "Element Labs",
    noteZh: "LM Studio 是由 Element Labs 开发的桌面应用，内置本地模型服务。",
    noteEn: "LM Studio is a desktop app by Element Labs with a built-in local model server.",
  },
  ollama: {
    id: "ollama",
    group: "inference",
    name: "Ollama",
    ownerZh: "Ollama 公司",
    ownerEn: "Ollama, Inc.",
    noteZh: "Ollama 是由 Ollama 公司提供的本地模型运行工具。",
    noteEn: "Ollama is a local model runtime from Ollama, Inc.",
  },
  litellm: {
    id: "litellm",
    group: "gateway",
    name: "LiteLLM",
    ownerZh: "BerriAI 开源项目",
    ownerEn: "BerriAI OSS project",
    noteZh: "LiteLLM 是由 BerriAI 维护的开源 LLM API 网关。",
    noteEn: "LiteLLM is an open-source LLM API gateway maintained by BerriAI.",
  },
  openrouter: {
    id: "openrouter",
    group: "gateway",
    name: "OpenRouter",
    ownerZh: "OpenRouter 公司",
    ownerEn: "OpenRouter, Inc.",
    noteZh: "OpenRouter 是由 OpenRouter 公司运营的云端多模型 API 聚合平台。",
    noteEn: "OpenRouter is a cloud multi-model API aggregation platform operated by OpenRouter, Inc.",
  },
};

/** Known engine metadata, or undefined for custom / unknown wire identifiers. */
export function providerEngineInfo(type: string): ProviderEngineInfo | undefined {
  return Object.hasOwn(PROVIDER_ENGINE_INFO, type) ? PROVIDER_ENGINE_INFO[type as ProviderEngineType] : undefined;
}

/** Engine types in one group, preserving PROVIDER_ENGINE_TYPES order. */
export function providerEngineGroupTypes(group: ProviderEngineGroup): ProviderEngineType[] {
  return PROVIDER_ENGINE_TYPES.filter(id => PROVIDER_ENGINE_INFO[id].group === group);
}

/** Option text: product name plus owner for known engines; raw identifier otherwise. */
export function providerEngineOptionLabel(type: string, zh: boolean): string {
  const info = providerEngineInfo(type);
  return info ? `${info.name} · ${zh ? info.ownerZh : info.ownerEn}` : type;
}

/** Short owner qualifier for the status chip; undefined for unknown engines. */
export function providerEngineOwner(type: string, zh: boolean): string | undefined {
  const info = providerEngineInfo(type);
  return info ? (zh ? info.ownerZh : info.ownerEn) : undefined;
}

/** Full attribution sentence shown under the selector; undefined for unknown engines. */
export function providerEngineNote(type: string, zh: boolean): string | undefined {
  const info = providerEngineInfo(type);
  return info ? (zh ? info.noteZh : info.noteEn) : undefined;
}
