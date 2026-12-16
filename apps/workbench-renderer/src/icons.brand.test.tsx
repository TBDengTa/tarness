import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AiAvatar, BrandMark } from "./icons";

afterEach(cleanup);

it("renders the transparent brand mark as an image", () => {
  const { container } = render(<BrandMark className="logo" size={22} />);
  const img = container.querySelector("img.logo") as HTMLImageElement | null;
  expect(img).not.toBeNull();
  expect(img?.getAttribute("src")).toContain("brand-mark.png");
  expect(img?.width).toBe(22);
  expect(img?.height).toBe(22);
});

it("renders both theme variants of the AI agent avatar", () => {
  const { container } = render(<AiAvatar className="ce-avatar" size={96} />);
  const avatar = container.querySelector(".ai-avatar.ce-avatar") as HTMLElement | null;
  expect(avatar).not.toBeNull();
  expect(avatar?.getAttribute("aria-hidden")).toBe("true");
  expect(avatar?.style.width).toBe("96px");
  expect(avatar?.style.height).toBe("96px");
  const orange = avatar?.querySelector("img.ai-avatar-orange") as HTMLImageElement | null;
  const black = avatar?.querySelector("img.ai-avatar-black") as HTMLImageElement | null;
  expect(orange?.getAttribute("src")).toContain("ai-avatar-orange.png");
  expect(black?.getAttribute("src")).toContain("ai-avatar-black.png");
});