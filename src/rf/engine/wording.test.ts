import { describe, expect, it } from "vitest";
import { BANNED_PHRASES, findBannedWording } from "./wording";

describe("findBannedWording", () => {
  it("exports the list of banned phrases", () => {
    expect(BANNED_PHRASES).toContain("stop");
    expect(BANNED_PHRASES).toContain("safe");
    expect(BANNED_PHRASES).toContain("pause");
  });

  it("flags imperative medication-change verbs and phrases", () => {
    expect(findBannedWording("Stop taking metformin before your lab draw.")).toContain("stop");
    expect(findBannedWording("You should reduce the dose.")).toContain("reduce");
    expect(findBannedWording("Increase your dose to 20 mg.")).toContain("increase");
    expect(findBannedWording("Switch to rosuvastatin instead.")).toContain("switch");
    expect(findBannedWording("Skip your morning dose.")).toContain("skip");
    expect(findBannedWording("Discontinue biotin immediately.")).toContain("discontinue");
    expect(findBannedWording("Cut back on creatine.")).toContain("cut back");
    expect(findBannedWording("Lower your testosterone dose.")).toContain("lower your");
    expect(findBannedWording("Raise your thyroid dose.")).toContain("raise your");
  });

  it("allows descriptive/noun and inflected forms of verbs", () => {
    expect(findBannedWording("Creatine causes an increase in serum creatinine.")).toEqual([]);
    expect(findBannedWording("ALT typically increases by 10–30%.")).toEqual([]);
    expect(findBannedWording("Increased hematocrit is expected on TRT.")).toEqual([]);
    expect(findBannedWording("Atorvastatin reduces LDL cholesterol.")).toEqual([]);
    expect(findBannedWording("Reduced TSH is common with levothyroxine.")).toEqual([]);
    expect(findBannedWording("Effects resolve after therapy is stopped or discontinued.")).toEqual([]);
    expect(findBannedWording("A mild increase of 15% is commonly reported.")).toEqual([]);
  });

  it("flags safe and safely, but allows safety", () => {
    expect(findBannedWording("This result is safe.")).toContain("safe");
    expect(findBannedWording("SAFE to ignore.")).toContain("safe");
    expect(findBannedWording("You can safely wait until next year.")).toContain("safely");
    expect(findBannedWording("See FDA safety communication on biotin interference.")).toEqual([]);
  });

  it("flags reassuring/diagnostic phrases", () => {
    expect(findBannedWording("This is nothing to worry about.")).toContain("nothing to worry about");
    expect(findBannedWording("Mild elevation is normal for you.")).toContain("normal for you");
    expect(findBannedWording("This means you have hypothyroidism.")).toContain("you have");
  });

  it("enforces the special pause rule", () => {
    expect(findBannedWording("Pause biotin for 48 hours before bloodwork.")).toContain("pause");
    expect(
      findBannedWording("Confirm with your lab or clinician whether to pause biotin."),
    ).toContain("pause");
    expect(
      findBannedWording(
        "Some labs recommend a 48–72 hour pause before testing; confirm with your lab or clinician.",
      ),
    ).toEqual([]);
    // Whole-word aware: "menopause" does not trigger "pause"
    expect(findBannedWording("Reference ranges shift after menopause.")).toEqual([]);
  });
});
