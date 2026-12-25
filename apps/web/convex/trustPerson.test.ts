import { expect, test } from "vitest";
import { isEstate, trustPerson } from "./lib/ownerSearch";

test.each([
  ["Doe Dana T Revo Trust", "Doe Dana T"],
  ["Dana C Doe Living Trust", "Doe Dana C"],
  ["Dana Carol Doe Living Trust", "Doe Dana Carol"],
  ["Dana Doe Living Trust", "Doe Dana"],
  ["Doe Dana Estate", "Doe Dana"],
  ["Doe Dana J Jr Estate", "Doe Dana J Jr"],
  ["Doe Family Trust", undefined], ["Jx Living Trust", undefined], ["C J Residence Trust", undefined], ["Jx 2021 Trust", undefined],
  ["De La Doe Family Trust", undefined], ["Doe Dana & Pat Living Trust", undefined], ["First Bank Trust", undefined],
  ["Doe Real Estate", undefined], ["Doe Dana", undefined],
])("%s is searched as %s", (name, person) => expect(trustPerson({ name })).toBe(person));

test("a company is never read as a person, and only an estate is one", () => {
  expect(trustPerson({ name: "Doe Dana Trust", company: "Doe Dana Trust" })).toBeUndefined();
  expect(["Doe Dana Estate", "Doe Real Estate", "Doe Dana Trust"].map(isEstate)).toEqual([true, false, false]);
});
