import type { Rules } from "./types.js";

/**
 * The proposed MVP ruleset. Several of these are still open questions
 * (HP, mutual fire, anti-stall), so they are numbers here rather than
 * logic: change a value, re-run the tests and the simulator, playtest.
 */
export const DEFAULT_RULES: Readonly<Rules> = Object.freeze({
  startingHp: 1,
  startingAmmo: 0,
  ammoPerReload: 1,
  maxAmmo: 3,
  fireCost: 1,
  fireDamage: 1,
  doubleFireCost: 2,
  maxConsecutiveBlocks: 2,
  maxRounds: 30,
  minPlayers: 2,
  maxPlayers: 6,
});

export function makeRules(overrides: Partial<Rules> = {}): Rules {
  const rules: Rules = { ...DEFAULT_RULES, ...overrides };

  const positiveInts: (keyof Rules)[] = [
    "startingHp",
    "ammoPerReload",
    "maxAmmo",
    "fireCost",
    "fireDamage",
    "doubleFireCost",
    "maxConsecutiveBlocks",
    "maxRounds",
    "minPlayers",
    "maxPlayers",
  ];
  for (const key of positiveInts) {
    if (!Number.isInteger(rules[key]) || rules[key] < 1) {
      throw new Error(`Rule "${key}" must be a positive integer (got ${rules[key]})`);
    }
  }
  if (!Number.isInteger(rules.startingAmmo) || rules.startingAmmo < 0) {
    throw new Error(`Rule "startingAmmo" must be a non-negative integer`);
  }
  if (rules.startingAmmo > rules.maxAmmo) {
    throw new Error(`startingAmmo cannot exceed maxAmmo`);
  }
  if (rules.fireCost > rules.maxAmmo) {
    throw new Error(`fireCost cannot exceed maxAmmo, or nobody could ever fire`);
  }
  if (rules.doubleFireCost > rules.maxAmmo) {
    throw new Error(`doubleFireCost cannot exceed maxAmmo, or nobody could ever double fire`);
  }
  if (rules.doubleFireCost <= rules.fireCost) {
    throw new Error(`doubleFireCost must be greater than fireCost`);
  }
  if (rules.minPlayers < 2 || rules.minPlayers > rules.maxPlayers) {
    throw new Error(`Need 2 <= minPlayers <= maxPlayers`);
  }
  return rules;
}
