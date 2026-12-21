/**
 * Provider account-balance capability rules shared by Host and renderer.
 *
 * Only providers with an official balance endpoint that accepts the same API
 * key used for inference belong here. Plan quota endpoints that require a
 * separate key pair or browser login deliberately do not.
 */

export type ModelProviderBalanceProvider = "deepseek" | "kimi" | "stepfun" | "siliconflow";

export interface ProviderBalanceTarget {
  readonly provider: ModelProviderBalanceProvider;
  readonly url: string;
  readonly currency: string;
}

export interface ProviderBalanceCandidate {
  readonly providerId?: string | undefined;
  readonly endpointUrl?: string | undefined;
}

/**
 * Resolve the official balance endpoint for a provider base URL, or undefined
 * when the operator exposes no public API-key balance interface.
 */
export function providerBalanceTarget(input: ProviderBalanceCandidate): ProviderBalanceTarget | undefined {
  const raw = input.endpointUrl?.trim();
  if (!raw) return undefined;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase();

  if (host === "api.siliconflow.cn" || host === "api.siliconflow.com") {
    return { provider: "siliconflow", url: url.origin + "/v1/user/info", currency: host.endsWith(".cn") ? "CNY" : "USD" };
  }
  if (host === "api.deepseek.com") {
    return { provider: "deepseek", url: `${url.origin}/user/balance`, currency: "" };
  }
  if (host === "api.moonshot.cn" || host === "api.moonshot.ai") {
    return {
      provider: "kimi",
      url: `${url.origin}/v1/users/me/balance`,
      currency: host === "api.moonshot.cn" ? "CNY" : "USD",
    };
  }
  if (host === "api.stepfun.com" || host === "api.stepfun.ai") {
    const path = url.pathname.replace(/\/+$/, "");
    // `/step_plan` is a subscription-plan route; `/v1/accounts` reports the
    // pay-as-you-go wallet and would be misleading for a Step Plan key.
    if (input.providerId === "step-plan" || path === "/step_plan" || path.startsWith("/step_plan/")) return undefined;
    return {
      provider: "stepfun",
      url: `${url.origin}/v1/accounts`,
      currency: host === "api.stepfun.com" ? "CNY" : "USD",
    };
  }
  return undefined;
}