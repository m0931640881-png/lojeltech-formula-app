import { describe, expect, it } from "vitest";
import { applyTransactions, buildIssueTransactions, mapOcrDraft, mapTaiwanDate, returnIssueTransactions, roundUpToHalfHand, scaleAmount } from "./logic";
import { INITIAL_DATA } from "./seed";

describe("production quantities", () => {
  it("rounds up to the next half hand and handles exact boundaries", () => {
    expect(roundUpToHalfHand(2049, 1000)).toBe(2.5);
    expect(roundUpToHalfHand(1000, 1000)).toBe(1);
    expect(roundUpToHalfHand(0.01, 1000)).toBe(0.5);
    expect(roundUpToHalfHand(10, 0)).toBe(0);
  });
  it("scales sample and standard quantities without accumulating display rounding", () => {
    expect(scaleAmount(75, 0.5)).toBe(37.5);
    expect(scaleAmount(12.5, 4.5)).toBe(56.25);
  });
});

describe("warehouse issue and void", () => {
  it("deducts ingredient totals at current hand count then returns them exactly once", () => {
    const recipe = INITIAL_DATA.recipes[0];
    const issue = buildIssueTransactions(recipe, 0.5, INITIAL_DATA.inventory, "現場人員", new Date("2026-12-31T02:00:00Z"));
    const afterIssue = applyTransactions(INITIAL_DATA.inventory, issue);
    expect(afterIssue.find((item) => item.name === "LJ685")?.quantity).toBe(1212.5);
    expect(afterIssue.find((item) => item.name === "PA")?.quantity).toBe(11600);
    const returned = returnIssueTransactions(afterIssue, issue);
    expect(returned.inventory.find((item) => item.name === "LJ685")?.quantity).toBe(1250);
    expect(returned.returns).toHaveLength(4);
    expect(returnIssueTransactions(returned.inventory, issue.map((row) => ({ ...row, voided: true }))).returns).toHaveLength(0);
  });
});

describe("OCR field normalization", () => {
  it("converts ROC dates to ISO and maps sample lines", () => {
    expect(mapTaiwanDate("115.12.30")).toBe("2026-12-30");
    const draft = mapOcrDraft({ type_code: "tpu", created_date: "115.12.30", basis_hands: 0.5, zone1_materials: [{ code: "LJ685", quantity: 75, unit: "KG" }], zone2_pigments: [{ name: "PA", quantity: 800, unit: "g" }] });
    expect(draft.typeCode).toBe("TPU");
    expect(draft.basisHands).toBe(0.5);
    expect(draft.createdDate).toBe("2026-12-30");
    expect(draft.ingredients?.map((row) => [row.name, row.perHand, row.unit])).toEqual([["LJ685", 75, "KG"], ["PA", 800, "g"]]);
  });
});
