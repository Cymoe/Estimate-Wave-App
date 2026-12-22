import { describe, expect, it, vi } from "vitest";
import { BulkDncError, pollBulkDnc, submitBulkDnc } from "./lib/bulkDnc";
import { CALL_TIMEOUT_MS } from "./lib/skipTrace";

const api = "https://tracerfy.com/v2/api/dnc";
const download = "https://tracerfy.nyc3.cdn.digitaloceanspaces.com/tracerfy/full.csv?token=secret";
const completed = { id: 5, pending: false, download_url: download, clean_download_url: "https://tracerfy.com/clean.csv" };
const header = "phone,label,national_dnc,state_dnc,state_dnc_list,litigator,is_clean";
const clean = "5125550100,,N,N,,N,Y";
const json = (value: unknown) => new Response(JSON.stringify(value));
const fake = () => vi.fn<typeof fetch>();

describe("Tracerfy bulk DNC", () => {
  it("submits each normalized phone once, including small batches", async () => {
    const request = fake().mockResolvedValueOnce(json({ dnc_queue_id: 5, status: "pending" }));
    await expect(submitBulkDnc("key", ["+1 (512) 555-0100", "5125550100", "5125550101"], request)).resolves.toBe(5);
    expect(request).toHaveBeenCalledExactlyOnceWith(`${api}/scrub/`, expect.objectContaining({
      method: "POST",
      redirect: "error",
      headers: expect.objectContaining({ Authorization: "Bearer key", "Content-Type": "application/json" }),
      body: JSON.stringify({ phones: ["5125550100", "5125550101"] }),
    }));
  });

  it("rejects missing credentials, invalid phones and empty batches locally", async () => {
    const request = fake();
    await expect(submitBulkDnc("", ["5125550100"], request)).rejects.toThrow(BulkDncError);
    await expect(submitBulkDnc("key", ["5125550100", "bad"], request)).rejects.toThrow(BulkDncError);
    await expect(submitBulkDnc("key", [], request)).rejects.toThrow(BulkDncError);
    expect(request).not.toHaveBeenCalled();
  });

  it("returns null for a pending job without downloading", async () => {
    const request = fake().mockResolvedValueOnce(json({ id: 5, pending: true }));
    await expect(pollBulkDnc("key", 5, request)).resolves.toBeNull();
    expect(request).toHaveBeenCalledExactlyOnceWith(`${api}/queue/5`, expect.objectContaining({
      method: "GET",
      redirect: "error",
      headers: expect.objectContaining({ Authorization: "Bearer key" }),
    }));
  });

  it("reads all rows, including quoted state lists, without forwarding credentials to storage", async () => {
    const csv = [
      "\uFEFF" + header,
      clean,
      '5125550101,"Last, ""First""",N,Y,"FL, TX",N,N',
      "5125550102,,Y,N,,N,N",
      '"+1 (512) 555-0103","multi\nline",N,N,,Y,N',
      "5125550104,,Y,Y,TX,Y,N",
      "",
    ].join("\r\n");
    const request = fake().mockResolvedValueOnce(json({ ...completed, phones_checked: 5, phones_clean: 1 })).mockResolvedValueOnce(new Response(csv));
    await expect(pollBulkDnc("key", 5, request)).resolves.toEqual([
      { number: "5125550100", dnc: false, litigator: false },
      { number: "5125550101", dnc: true, litigator: false },
      { number: "5125550102", dnc: true, litigator: false },
      { number: "5125550103", dnc: false, litigator: true },
      { number: "5125550104", dnc: true, litigator: true },
    ]);
    expect(request.mock.calls[1]).toEqual([download, { method: "GET", redirect: "error", signal: expect.anything() }]);
  });

  it("accepts Yes and No for is_clean while preserving each blocking flag", async () => {
    const csv = [
      header,
      "5125550100,,N,N,,N,Yes",
      "5125550101,,Y,N,,N,No",
      "5125550102,,N,Y,TX,N,No",
      "5125550103,,N,N,,Y,No",
    ].join("\r\n");
    const request = fake().mockResolvedValueOnce(json({ ...completed, phones_checked: 4, phones_clean: 1 })).mockResolvedValueOnce(new Response(csv));
    await expect(pollBulkDnc("key", 5, request)).resolves.toEqual([
      { number: "5125550100", dnc: false, litigator: false },
      { number: "5125550101", dnc: true, litigator: false },
      { number: "5125550102", dnc: true, litigator: false },
      { number: "5125550103", dnc: false, litigator: true },
    ]);
  });

  it.each([
    { id: 7 }, { pending: "false" }, { download_url: null }, { download_url: "secret" },
    { download_url: "https://tracerfy.com.example.org/full.csv" }, { download_url: "http://tracerfy.com/csv" },
    { download_url: "https://secret@tracerfy.com/full.csv" }, { download_url: "https://tracerfy.com:8080/full.csv" },
    { download_url: "https://other.nyc3.cdn.digitaloceanspaces.com/full.csv" },
  ])("rejects an invalid job or untrusted URL before downloading %#", async (fields) => {
    const request = fake().mockResolvedValueOnce(json({ ...completed, ...fields }));
    await expect(pollBulkDnc("key", 5, request)).rejects.toMatchObject({ retryable: false, message: expect.not.stringContaining("secret") });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    "", "not csv", header, header + "\n" + clean + "\n" + clean,
    header.replace("state_dnc_list", "dma") + "\n" + clean,
    header.replace("label", "phone") + "\n" + clean,
    header + "\n5125550100,,N,,N,Y",
    header + "\n5125550100,,N,N,,?,Y",
    header + "\n5125550100,,N,N,,N,N",
    header + "\n5125550100,,N,N,TX,N,Y",
    header + "\n5125550100,,Y,N,,N,Y",
    header + "\n5125550100,,N,N,,N,No",
    header + "\n5125550100,,Y,N,,N,Yes",
    header + "\n5125550100,,N,N,TX,N,Yes",
    header + "\n5125550100,,N,N,,Y,Yes",
    header + "\n5125550100,,No,N,,N,Yes",
    header + "\n5125550100,,N,Yes,TX,N,No",
    header + "\n5125550100,,N,N,,No,Yes",
    header + "\n5125550100,,N,N,,N,YES",
    header + "\n5125550100,,Y,N,,N,unknown",
    header + '\n5125550100,,N,N,,N,"Y',
    header + "\nwrong,,N,N,,N,Y",
  ])("fails closed on incomplete, malformed or contradictory results %#", async (csv) => {
    const request = fake().mockResolvedValueOnce(json(completed)).mockResolvedValueOnce(new Response(csv));
    await expect(pollBulkDnc("key", 5, request)).rejects.toThrow(BulkDncError);
  });

  it.each([{ phones_checked: 2 }, { phones_clean: 0 }])("checks the summary counts against the file %#", async (counts) => {
    const request = fake().mockResolvedValueOnce(json({ ...completed, ...counts })).mockResolvedValueOnce(new Response(header + "\n" + clean));
    await expect(pollBulkDnc("key", 5, request)).rejects.toThrow(BulkDncError);
  });

  it.each([400, 401, 402, 403, 404, 429, 503])("never retries a paid submission after HTTP %i", async (status) => {
    const request = fake().mockResolvedValueOnce(new Response("secret 5125550100", { status }));
    await expect(submitBulkDnc("key", ["5125550100"], request)).rejects.toMatchObject({
      status, retryable: false, message: expect.not.stringMatching(/secret|5125550100/),
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("does not expose response or network errors, or resubmit ambiguous jobs", async () => {
    const request = fake().mockRejectedValueOnce(new Error("secret")).mockResolvedValueOnce(new Response("secret")).mockResolvedValueOnce(json({ dnc_queue_id: -1 }));
    for (let i = 0; i < 3; i++) {
      await expect(submitBulkDnc("key", ["5125550100"], request)).rejects.toMatchObject({ retryable: false, message: expect.not.stringContaining("secret") });
    }
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("marks only transient read errors retryable", async () => {
    const request = fake().mockResolvedValueOnce(new Response("", { status: 429 })).mockResolvedValueOnce(json(completed))
      .mockResolvedValueOnce(new Response("", { status: 503 })).mockResolvedValueOnce(new Response("", { status: 402 }));
    await expect(pollBulkDnc("key", 5, request)).rejects.toMatchObject({ status: 429, retryable: true });
    await expect(pollBulkDnc("key", 5, request)).rejects.toMatchObject({ status: 503, retryable: true });
    await expect(pollBulkDnc("key", 5, request)).rejects.toMatchObject({ status: 402, retryable: false, message: expect.stringContaining("Insufficient credits") });
  });

  it("times out even after headers arrive and never repeats a paid request", async () => {
    vi.useFakeTimers();
    try {
      const request = fake().mockImplementation(async (_, init) => new Response(new ReadableStream({
        start(controller) { init?.signal?.addEventListener("abort", () => controller.error(new Error("secret"))); },
      })));
      const result = expect(submitBulkDnc("key", ["5125550100"], request)).rejects.toMatchObject({ retryable: false, message: expect.not.stringContaining("secret") });
      await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS);
      await result;
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
