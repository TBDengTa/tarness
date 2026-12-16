export interface CopyBundledEnginesInput {
  sourceRoot: string
  resourcesDir: string
  platform?: string
  arch?: string
}

export function copyBundledEnginesInto(input: CopyBundledEnginesInput): string