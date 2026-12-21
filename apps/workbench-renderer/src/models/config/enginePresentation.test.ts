import { describe, expect, it } from "vitest";
import { PROVIDER_ENGINE_TYPES } from "@tarness/client-contract";
import {
  PROVIDER_ENGINE_GROUPS,
  PROVIDER_ENGINE_INFO,
  providerEngineGroupTypes,
  providerEngineInfo,
  providerEngineNote,
  providerEngineOptionLabel,
  providerEngineOwner,
} from "./enginePresentation";

describe("enginePresentation", () => {
  it("annotates every selectable engine with a name, owner and note in both languages", () => {
    expect(Object.keys(PROVIDER_ENGINE_INFO).sort()).toEqual([...PROVIDER_ENGINE_TYPES].sort());
    for (const id of PROVIDER_ENGINE_TYPES) {
      const info = providerEngineInfo(id);
      expect(info, id).toBeDefined();
      if (!info) continue;
      expect(info.id).toBe(id);
      for (const value of [info.name, info.ownerZh, info.ownerEn, info.noteZh, info.noteEn]) {
        expect(value.trim().length, id).toBeGreaterThan(0);
      }
      expect(providerEngineOptionLabel(id, true)).toBe(`${info.name} · ${info.ownerZh}`);
      expect(providerEngineOptionLabel(id, false)).toBe(`${info.name} · ${info.ownerEn}`);
      expect(providerEngineOwner(id, true)).toBe(info.ownerZh);
      expect(providerEngineOwner(id, false)).toBe(info.ownerEn);
      expect(providerEngineNote(id, true)).toBe(info.noteZh);
      expect(providerEngineNote(id, false)).toBe(info.noteEn);
    }
  });

  it("keeps option labels unique and flags mistral.rs as a community project", () => {
    const labelsZh = PROVIDER_ENGINE_TYPES.map(id => providerEngineOptionLabel(id, true));
    const labelsEn = PROVIDER_ENGINE_TYPES.map(id => providerEngineOptionLabel(id, false));
    expect(new Set(labelsZh).size).toBe(labelsZh.length);
    expect(new Set(labelsEn).size).toBe(labelsEn.length);
    expect(providerEngineOwner("mistral.rs", true)).toContain("非 Mistral AI 官方");
    expect(providerEngineOwner("mistral.rs", false)).toContain("not official Mistral AI");
  });

  it("returns no attribution for unknown identifiers", () => {
    for (const type of ["my-gateway", "constructor", "__proto__", "toString"]) {
      expect(providerEngineInfo(type), type).toBeUndefined();
      expect(providerEngineOwner(type, true), type).toBeUndefined();
      expect(providerEngineOwner(type, false), type).toBeUndefined();
      expect(providerEngineNote(type, true), type).toBeUndefined();
      expect(providerEngineNote(type, false), type).toBeUndefined();
      expect(providerEngineOptionLabel(type, true), type).toBe(type);
      expect(providerEngineOptionLabel(type, false), type).toBe(type);
    }
  });

  it("groups engine types in catalog order with gateways last", () => {
    expect(PROVIDER_ENGINE_GROUPS.map(group => group.id)).toEqual(["inference", "gateway"]);
    const inference = providerEngineGroupTypes("inference");
    const gateway = providerEngineGroupTypes("gateway");
    expect([...inference, ...gateway]).toEqual([...PROVIDER_ENGINE_TYPES]);
    expect(gateway).toEqual(["litellm", "openrouter"]);
    for (const id of inference) expect(PROVIDER_ENGINE_INFO[id].group, id).toBe("inference");
    for (const id of gateway) expect(PROVIDER_ENGINE_INFO[id].group, id).toBe("gateway");
  });
});
