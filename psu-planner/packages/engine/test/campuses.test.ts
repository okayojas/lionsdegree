/** Which campuses a suggested plan is for (#74), against the label shapes
 * the shipped Bulletin actually uses. */
import { describe, it, expect } from "vitest";
import { CAMPUSES, campusesOfPlanLabel, campusesOfPlans, planIndexForCampus } from "../src/campuses.js";

const COMMONWEALTH = CAMPUSES.filter((c) => c.commonwealth).map((c) => c.id);

describe("reading a suggested plan's campus", () => {
  it("reads one campus", () => {
    expect(campusesOfPlanLabel("Accounting, B.S. at Abington Campus")).toEqual(["abington"]);
    expect(campusesOfPlanLabel("Nursing, B.S. at Lehigh Valley campus")).toEqual(["lehigh-valley"]);
    expect(campusesOfPlanLabel("Psychology, B.A. at New Kensington")).toEqual(["new-kensington"]);
    expect(campusesOfPlanLabel("History, B.A. at Greater Allegheny Campus")).toEqual(["greater-allegheny"]);
    expect(campusesOfPlanLabel("Biology, B.S. at Wilkes-Barre Campus")).toEqual(["wilkes-barre"]);
  });

  it("reads University Park, World Campus, and both", () => {
    expect(campusesOfPlanLabel("Economics, B.S. at University Park Campus")).toEqual(["university-park"]);
    expect(campusesOfPlanLabel("Psychology, B.A. at World Campus")).toEqual(["world"]);
    expect(campusesOfPlanLabel("X at University Park Campus and World Campus")).toEqual(["university-park", "world"]);
  });

  it("reads Commonwealth Campuses as every Commonwealth campus, less named exceptions", () => {
    expect(campusesOfPlanLabel("X at Commonwealth Campuses")).toEqual(COMMONWEALTH);
    expect(campusesOfPlanLabel("X at a Commonwealth Campus")).toEqual(COMMONWEALTH);
    expect(campusesOfPlanLabel("X at Commonwealth Campuses (except Altoona)")).toEqual(COMMONWEALTH.filter((c) => c !== "altoona"));
    expect(campusesOfPlanLabel("X at Commonwealth Campuses (Except Altoona Campus)")).not.toContain("altoona");
    expect(campusesOfPlanLabel("X at University Park Campus and Commonwealth Campuses")).toEqual(["university-park", ...COMMONWEALTH]);
    expect(campusesOfPlanLabel(
      "X at Commonwealth Campuses (For Change-of-Campus students who can take CHEM 213 at their Commonwealth Campus)",
    )).toEqual(COMMONWEALTH);
  });

  it("reads All Campuses and lists of several", () => {
    expect(campusesOfPlanLabel("X at All Campuses")).toHaveLength(CAMPUSES.length);
    expect(campusesOfPlanLabel("X at Altoona, Erie, and Harrisburg Campuses")).toEqual(["altoona", "erie", "harrisburg"]);
    expect(campusesOfPlanLabel("X at University Park, Abington, Shenango, and World Campus Campuses"))
      .toEqual(["university-park", "world", "abington", "shenango"]);
    expect(campusesOfPlanLabel(
      "X at Beaver Campus, Harrisburg Campus, Hazelton Campus, Lehigh Valley Campus, Mont Alto Campus, Shenango Campus, University Park Campus, and World Campus",
    )).toEqual(["university-park", "world", "beaver", "harrisburg", "hazleton", "lehigh-valley", "mont-alto", "shenango"]);
  });

  it("reads a 2+2 plan as both the start and the finish", () => {
    expect(campusesOfPlanLabel("X at Berks Campus and Ending at University Park Campus")).toEqual(["university-park", "berks"]);
  });

  it("ignores what follows the campus", () => {
    expect(campusesOfPlanLabel("X at Erie Campus (3-Year Accelerated Plan)")).toEqual(["erie"]);
    expect(campusesOfPlanLabel("X at University Park Campus (Last Names Starting with A-K)")).toEqual(["university-park"]);
    expect(campusesOfPlanLabel("X at New Kensington Campus with Behavioral Health and Counseling Psychology Certificate")).toEqual(["new-kensington"]);
  });

  it("does not take a program's own name for a campus", () => {
    // "York" in "New York Studies" is not York campus: only the part after " at " is read.
    expect(campusesOfPlanLabel("New York Studies, B.A. at Abington Campus")).toEqual(["abington"]);
  });

  it("covers nothing where it cannot read the label", () => {
    expect(campusesOfPlanLabel("")).toEqual([]);
    expect(campusesOfPlanLabel("Plan 1")).toEqual([]);
  });
});

describe("a program's campuses and its plan for a campus", () => {
  const labels = ["Biology, B.S. at University Park Campus", "Biology, B.S. at Commonwealth Campuses"];
  it("joins its plans' campuses", () => {
    expect(campusesOfPlans(labels)).toEqual(["university-park", ...COMMONWEALTH]);
  });
  it("finds the first plan for the student's campus, or none", () => {
    expect(planIndexForCampus(labels, "abington")).toBe(1);
    expect(planIndexForCampus(labels, "university-park")).toBe(0);
    expect(planIndexForCampus(labels, "world")).toBeNull();
  });

  it("prefers the campus's own plan to one written for everywhere", () => {
    // Elementary and Early Childhood Education, as the 2026-2027 Bulletin lists it.
    const ed = [
      "Elementary and Early Childhood Education, B.S. at University Park Campus and Commonwealth Campuses",
      "Elementary and Early Childhood Education, B.S. at Abington Campus",
      "Elementary and Early Childhood Education, B.S. at Altoona Campus",
    ];
    expect(planIndexForCampus(ed, "abington")).toBe(1);
    expect(planIndexForCampus(ed, "altoona")).toBe(2);
    expect(planIndexForCampus(ed, "york")).toBe(0);
    expect(planIndexForCampus(ed, "university-park")).toBe(0);
  });
});
