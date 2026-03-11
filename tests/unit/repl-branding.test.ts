import { describe, expect, it } from "vitest";
import { buildSplashLayout, selectSplashTier } from "../../src/cli/repl/branding.js";

describe("repl branding layout", () => {
  it("selects wide, medium, and compact tiers by width", () => {
    expect(selectSplashTier(120)).toBe("wide");
    expect(selectSplashTier(84)).toBe("medium");
    expect(selectSplashTier(60)).toBe("compact");
  });

  it("keeps rendered lines within the selected tier width budget", () => {
    const wide = buildSplashLayout(120);
    expect(wide.tier).toBe("wide");
    expect(wide.mascotLines).toEqual([]);
    expect(wide.primaryLines.every((line) => line.length <= 68)).toBe(true);

    const medium = buildSplashLayout(84);
    expect(medium.tier).toBe("medium");
    expect(medium.mascotLines).toEqual([]);
    expect(medium.primaryLines.every((line) => line.length <= 68)).toBe(true);

    const compact = buildSplashLayout(60);
    expect(compact.tier).toBe("compact");
    expect(compact.primaryLines.every((line) => line.length <= 60)).toBe(true);
    expect(compact.primaryLines.join(" ")).toContain("DEEPLATCH");
  });
});
