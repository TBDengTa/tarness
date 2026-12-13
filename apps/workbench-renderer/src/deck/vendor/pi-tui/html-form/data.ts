/**
 * Form value and validation helpers for the renderer's interaction forms.
 *
 * The ported UI imported these from `@oh-my-pi/pi-tui/html-form/data`, a path the
 * upstream vendor tree never shipped (upstream only ships `model.ts`). This file
 * implements the three helpers the UI actually calls, following native HTML form
 * submission rules: empty controls contribute no entry, numeric controls submit a
 * number when parseable and their raw text otherwise, and a required control with
 * no answer is an error while a selected option with an empty value is an answer.
 *
 * Field types come from `@tarness/studio-protocol` (interaction forms), so the
 * helpers take that vocabulary rather than the parser's `ChoiceField`/`TextField`.
 */

import type { FormAnswerData, FormAnswerValue, FormChoiceField, FormTextField, InteractionFormField } from "@tarness/studio-protocol";
import { spansText } from "./model";

/** Caption the UI adds for the free-text answer of a choice control. */
export const OTHER_LABEL = "Other";

/** Trim, then treat an empty subject as unanswered. */
function answered(text: string): string | undefined {
  const trimmed = text.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Value a text control submits, or `undefined` when it contributes nothing. */
export function textValue(field: FormTextField, text: string): FormAnswerValue | undefined {
  const raw = answered(text);
  if (raw === undefined) return undefined;
  if (field.type === "number") {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : raw;
  }
  return raw;
}

/**
 * Value a choice control submits.
 *
 * `checked` holds the indexes the user picked; `other` is the free-text answer
 * when the control offers one. A lone checkbox submits a scalar (native HTML),
 * a group submits an array, and a single choice submits one string.
 */
export function choiceValue(
  field: FormChoiceField,
  checked: ReadonlySet<number>,
  other?: string,
): FormAnswerValue | undefined {
  const extra = other === undefined ? undefined : answered(other);
  const picked = field.options.filter((_, index) => checked.has(index));
  if (!field.multi) {
    if (extra !== undefined) return extra;
    const option = picked[0];
    return option === undefined ? undefined : option.value;
  }
  const values = picked.map(option => option.value);
  if (extra !== undefined) values.push(extra);
  if (field.options.length === 1 && values.length === 1) return values[0];
  return values;
}

/** Validation message for a control, or `undefined` when it may be submitted. */
export function fieldError(field: InteractionFormField, value: FormAnswerValue | undefined): string | undefined {
  if (field.kind === "text") {
    if (value === undefined) return field.required ? "Fill out this field" : undefined;
    if (typeof value === "number") {
      if (field.min !== undefined && value < field.min) return `Value must be greater than or equal to ${field.min}`;
      if (field.max !== undefined && value > field.max) return `Value must be less than or equal to ${field.max}`;
      return undefined;
    }
    if (field.type === "number") return "Enter a number";
    if (typeof value !== "string") return undefined;
    if (field.minLength !== undefined && value.length < field.minLength) return "Too short";
    if (field.maxLength !== undefined && value.length > field.maxLength) return "Too long";
    if (field.pattern !== undefined) {
      try {
        if (!new RegExp(`^(?:${field.pattern})$`, "u").test(value)) return "Match the requested format";
      } catch {
        // A pattern the Runtime could not compile is not the user's problem.
        return undefined;
      }
    }
    return undefined;
  }
  if (value === undefined || (Array.isArray(value) && value.length === 0)) {
    return field.required ? "Select at least one option" : undefined;
  }
  return undefined;
}

/**
 * Native-style review rows for the submitted data: one row per named control,
 * with the answer already formatted the way the user submitted it.
 */
export function formAnswers(
  form: { readonly fields: readonly InteractionFormField[]; readonly hidden?: readonly (readonly [string, string])[]; readonly sections?: readonly unknown[]; readonly cards?: readonly unknown[] },
  data: FormAnswerData,
): Array<{ field: InteractionFormField; answer: string }> {
  void form.hidden;
  void form.cards;
  const rows: Array<{ field: InteractionFormField; answer: string }> = [];
  for (const field of form.fields) {
    const value = data[field.name];
    rows.push({ field, answer: formatAnswer(field, value) });
  }
  return rows;
}

function formatAnswer(field: InteractionFormField, value: FormAnswerValue | undefined): string {
  if (value === undefined) return "";
  if (field.kind === "text") return String(value);
  const labels = (candidate: string) => {
    const option = field.options.find(entry => entry.value === candidate);
    return option === undefined ? candidate : spansText(option.label) || candidate;
  };
  if (Array.isArray(value)) return value.map(labels).join(", ");
  return labels(String(value));
}
