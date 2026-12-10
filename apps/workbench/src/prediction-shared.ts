import type {
  PredictionChannel,
  PredictionEvent,
  PredictionInput,
} from "@tarness/studio-protocol";
export const PREDICTION_CHANNELS = {
  attach: "tarness:desktop:prediction-attach",
  input: "tarness:desktop:prediction-input",
  detach: "tarness:desktop:prediction-detach",
  import: "tarness:desktop:prediction-import",
  event: "tarness:desktop:prediction-event",
} as const;
export interface PredictionResult {
  ok: boolean;
  channelLost?: true;
  cancelled?: boolean;
  message?: string;
  count?: number;
  truncated?: boolean;
}
export type PredictionAttach = PredictionChannel;
export type PredictionControl = {
  channelId: string;
  input: Exclude<PredictionInput, { kind: "import" }>;
};
export type { PredictionEvent };
