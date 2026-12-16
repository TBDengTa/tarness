import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "../i18n";
import { OnboardingHost } from "./OnboardingTour";
import {
  ONBOARDING_STORAGE_KEY,
  ONBOARDING_TOUR_ID,
  __resetOnboardingForTests,
  __setOnboardingAutoOpenForTests,
  openOnboardingTour,
} from "./onboardingState";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "../settings/startupNotice";

function mount() {
  return render(<I18nProvider forcedLanguage="en"><OnboardingHost /></I18nProvider>);
}

const closeButton = () => screen.queryByRole("button", { name: "Close tutorial" });

describe("workbench onboarding tour", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
    __resetOnboardingForTests();
    __setOnboardingAutoOpenForTests(true);
  });
  afterEach(() => {
    cleanup();
    __setOnboardingAutoOpenForTests(false);
    __resetOnboardingForTests();
  });

  it("does not open automatically on first launch; Help opens it closable at any step", async () => {
    mount();
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => openOnboardingTour());
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(closeButton()).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open again once completed, and opens from Help without touching storage", async () => {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID);
    mount();
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => openOnboardingTour());
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(closeButton()).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the startup notice on first launch without forcing the tutorial", async () => {
    localStorage.removeItem(STARTUP_NOTICE_STORAGE_KEY);
    mount();
    expect(screen.getByRole("dialog").getAttribute("aria-labelledby")).toBe("startupNoticeTitle");
  });
});