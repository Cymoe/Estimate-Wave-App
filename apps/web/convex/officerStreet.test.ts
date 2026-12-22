import { describe, expect, test } from "vitest";
import { personLocation } from "./lib/investorDiscovery";
import { officerPlan } from "./lib/officerSearch";
import { enformion, streetAddress, tracerfy } from "./lib/skipTrace";

describe("A decision maker's filing address", () => {
  test.each([
    "100 Sample Rd, Ste. #7, Big Spring TX 79720-1234",
    "100 Sample Rd, Ste. #7, Big Spring, tx, 79720",
    "100 Sample Rd\r\nSte. #7\r\nBig Spring, TX 79720",
  ])("keeps a suite with the street in %s", (line) => {
    expect(streetAddress(line)).toEqual({
      address: "100 Sample Rd Ste. #7",
      city: "Big Spring",
      state: "TX",
      zip: "79720",
    });
  });

  test("keeps city names distinct from unit markers, including addresses without ZIPs", () => {
    expect(streetAddress("100 Sample Rd, Florence AZ")).toEqual({
      address: "100 Sample Rd",
      city: "Florence",
      state: "AZ",
    });
    expect(streetAddress("100 Sample Rd, Midland, 79701")).toEqual({
      address: "100 Sample Rd",
      city: "Midland",
      state: "TX",
      zip: "79701",
    });
    expect(streetAddress("100 W. Sample Rd, Unit 7,, Miami, FL, 33101")).toEqual({
      address: "100 W. Sample Rd Unit 7",
      city: "Miami",
      state: "FL",
      zip: "33101",
    });
  });

  test.each([
    "P.O. Box 7, Midland TX 79701",
    "100 Sample Rd, PO BOX 7, Midland, TX, 79701",
    "100 Sample Rd PMB 7, Midland TX 79701",
    "100 Sample Rd, Suite 7, TX 79701",
    "100 Sample Rd, TX, 79701",
    "100 Sample Rd, Midland, ZZ 79701",
    "100 Sample Rd, Suite 7, Midland",
    "100 Sample Rd Midland TX 79701",
    "100 Sample Rd, Other Place, Midland, TX 79701",
    "100 Sample St., Unit 7, Toronto, ON, M1A1A1",
    "Unit 7-100 Sample St, Toronto, ON, M1A1A1",
    "Midland, TX, 79701",
  ])("does not treat an ambiguous address or mailbox as a street in %s", (line) => {
    expect(streetAddress(line)).toBeUndefined();
  });

  test("public and paid searches agree on the city without disclosing street or ZIP in public queries", () => {
    const person = { name: "Taylor Sample", source: "roll", address: "90 Sample Street, Unit 7, Big Spring, Texas, 79720" };
    const input = { name: "Example LLC", company: "Example LLC", mailing: {}, person };
    const portfolio = { county: "Midland", city: "Midland", domains: [], streets: [], peers: [] };
    expect(streetAddress(person.address)).toEqual({ address: "90 Sample Street Unit 7", city: "Big Spring", state: "TX", zip: "79720" });
    expect(personLocation(input, person.name)?.street).toBe("90 sample st unit 7");
    const plan = officerPlan(input, portfolio);
    expect(plan?.places[0]).toEqual({ city: "Big Spring", state: "TX" });
    expect(plan?.queries.join(" ")).not.toMatch(/Street|Unit|79720|90/);
    const box = { ...input, person: { ...person, address: "P.O. Box 3, Odessa, TX" } };
    expect(officerPlan(box, portfolio)?.places[0].city).toBe("Odessa");
    expect(personLocation(box, person.name)).toBeUndefined();
  });

  test("both lookup sources use the parsed address ahead of unrelated property or company addresses", async () => {
    const requests: unknown[] = [];
    const send: typeof fetch = async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      return Response.json({ hit: false });
    };
    const input = {
      name: "Sample LLC",
      company: "Sample LLC",
      person: { name: "Taylor Sample", source: "tx-comptroller", address: "100 Sample Rd, Apt 2, Midland TX 79701" },
      property: { address: "200 Property St", city: "Odessa", state: "TX" },
      mailing: { address: "300 Office St", city: "Dallas", state: "TX" },
    };
    await tracerfy("sample", send).trace(input);
    await enformion("sample", "sample", send).trace(input);
    expect(requests[0]).toMatchObject({
      address: "100 Sample Rd Apt 2",
      city: "Midland",
      state: "TX",
      zip: "79701",
      find_owner: false,
    });
    expect(requests[1]).toMatchObject({
      Address: { addressLine1: "100 Sample Rd Apt 2", addressLine2: "Midland, TX 79701" },
    });
  });
});
