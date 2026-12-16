import { useCallback, type ReactNode } from "react";
import { lazyPanel } from "../DeferredPanel";
import { StartupNotice } from "../StartupNotice";
import { closeOnboardingTour, useOnboardingTourMode } from "./onboardingState";

const OnboardingTour = lazyPanel(() => import("./OnboardingTour").then(module => ({ default: module.OnboardingTour })));

export function OnboardingHost(): ReactNode {
  const mode = useOnboardingTourMode();
  const onClose = useCallback(() => closeOnboardingTour(), []);
  return (
    <>
      {mode !== null ? <OnboardingTour mode={mode} onClose={onClose} /> : null}
      <StartupNotice />
    </>
  );
}