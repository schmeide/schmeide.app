import { ScheduleAlreadyRunning } from "@temporalio/client";
import { describe, expect, it, vi } from "vitest";
import {
  apexOf,
  CUSTOM_DOMAINS_SCHEDULE_ID,
  detectDnsProvider,
  DNS_PROVIDERS,
  DOMAIN_STATES,
  ensureCustomDomainsSchedule,
  evaluateDnsCheck,
  expectedDnsRecords,
  normalizeDomain,
  type FoundDnsRecords,
} from "../domains.ts";
import { BadInputError } from "../errors.ts";

describe("constants", () => {
  it("exports the expected domain states and DNS providers", () => {
    expect(DOMAIN_STATES).toEqual([
      "waiting_records",
      "records_wrong",
      "securing",
      "connected",
      "stopped_working",
    ]);
    expect(DNS_PROVIDERS).toEqual([
      "cloudflare",
      "godaddy",
      "namecheap",
      "route53",
      "squarespace",
      "porkbun",
      "digitalocean",
      "generic",
    ]);
  });
});

describe("normalizeDomain", () => {
  it("strips scheme, paths, trailing dots, and lowercases valid subdomains", () => {
    expect(normalizeDomain("  HTTPS://Invoices.MyBakery.com/orders?x=1#top  ")).toBe(
      "invoices.mybakery.com"
    );
    expect(normalizeDomain("http://app.my-shop.co.uk./")).toBe("app.my-shop.co.uk");
    expect(normalizeDomain("orders.east.mybakery.com.")).toBe("orders.east.mybakery.com");
    expect(normalizeDomain("app1.mybakery.example")).toBe("app1.mybakery.example");
  });

  it("rejects empty strings, invalid hostnames, and IP addresses", () => {
    for (const bad of [
      "",
      "   ",
      "not a domain",
      "-bad.mybakery.com",
      "bad-.mybakery.com",
      "app..mybakery.com",
      ".app.mybakery.com",
      "app.mybakery.com:8080",
      "127.0.0.1",
      "192.168.1.50",
      "[::1]",
      "localhost",
      "app.localhost",
      "app.mybakery.local",
      "app.123",
      `${"a".repeat(64)}.mybakery.com`,
    ]) {
      expect(() => normalizeDomain(bad), `expected ${JSON.stringify(bad)} to throw`).toThrow(
        BadInputError
      );
    }
  });

  it("rejects Schmeide domains", () => {
    for (const reserved of [
      "schmeide.app",
      "orders.schmeide.app",
      "schmeide.com",
      "apps.schmeide.com",
      "orders.apps.schmeide.com",
    ]) {
      expect(() => normalizeDomain(reserved)).toThrow(BadInputError);
    }
  });

  it("rejects apex domains with a helpful suggestion to use app.<domain>", () => {
    expect(() => normalizeDomain("mybakery.com")).toThrow(/app\.mybakery\.com/);
    expect(() => normalizeDomain("https://mybakery.co.uk/")).toThrow(/app\.mybakery\.co\.uk/);
  });
});

describe("apexOf", () => {
  it("extracts the registrable apex domain for standard and two-part suffixes", () => {
    expect(apexOf("invoices.mybakery.com")).toBe("mybakery.com");
    expect(apexOf("a.b.mybakery.com")).toBe("mybakery.com");
    expect(apexOf("orders.mybakery.co.uk")).toBe("mybakery.co.uk");
    expect(apexOf("shop.orders.mybakery.com.au")).toBe("mybakery.com.au");
  });
});

describe("detectDnsProvider", () => {
  it.each([
    [["dana.ns.cloudflare.com", "walt.ns.cloudflare.com"], "cloudflare"],
    [["NS15.DOMAINCONTROL.COM.", "ns16.domaincontrol.com"], "godaddy"],
    [["dns1.registrar-servers.com", "dns2.registrar-servers.com"], "namecheap"],
    [["ns-123.awsdns-15.com", "ns-456.awsdns-57.co.uk"], "route53"],
    [["ns-cloud-c1.googledomains.com"], "squarespace"],
    [["dns1.p01.nsone.net", "ns1.squarespacedns.com"], "squarespace"],
    [["curitiba.ns.porkbun.com", "fortaleza.ns.porkbun.com"], "porkbun"],
    [["ns1.digitalocean.com", "ns2.digitalocean.com"], "digitalocean"],
    [["ns1.custom-isp.example", "ns2.custom-isp.example"], "generic"],
    [[], "generic"],
  ] as const)("maps %j -> %s", (nsRecords, expected) => {
    expect(detectDnsProvider(nsRecords)).toBe(expected);
  });
});

describe("expectedDnsRecords", () => {
  it("returns TXT verification and CNAME target records", () => {
    expect(
      expectedDnsRecords("invoices.mybakery.com", "tok123", "invoices-abc123.apps.schmeide.com")
    ).toEqual([
      {
        type: "TXT",
        host: "_schmeide.invoices.mybakery.com",
        value: "schmeide-verify=tok123",
      },
      {
        type: "CNAME",
        host: "invoices.mybakery.com",
        value: "invoices-abc123.apps.schmeide.com",
      },
    ]);
  });
});

describe("evaluateDnsCheck", () => {
  const expected = expectedDnsRecords(
    "invoices.mybakery.com",
    "tok123",
    "invoices-abc123.apps.schmeide.com"
  );
  const empty: FoundDnsRecords = { txtValues: [], cnameValues: [], aValues: [] };
  const valid: FoundDnsRecords = {
    txtValues: ["schmeide-verify=tok123"],
    cnameValues: ["INVOICES-ABC123.APPS.SCHMEIDE.COM."],
    aValues: [],
  };

  it("stays waiting_records when no records exist yet", () => {
    expect(evaluateDnsCheck({ expected, found: empty, previousState: "waiting_records" })).toEqual({
      state: "waiting_records",
      lastError: null,
    });
  });

  it("transitions waiting_records -> securing -> connected when TXT and CNAME match", () => {
    expect(evaluateDnsCheck({ expected, found: valid, previousState: "waiting_records" })).toEqual({
      state: "securing",
      lastError: null,
    });
    expect(evaluateDnsCheck({ expected, found: valid, previousState: "securing" })).toEqual({
      state: "connected",
      lastError: null,
    });
    expect(evaluateDnsCheck({ expected, found: valid, previousState: "connected" })).toEqual({
      state: "connected",
      lastError: null,
    });
  });

  it("respects explicit certReady flag when provided", () => {
    expect(
      evaluateDnsCheck({
        expected,
        found: valid,
        previousState: "waiting_records",
        certReady: true,
      })
    ).toEqual({
      state: "connected",
      lastError: null,
    });
    expect(
      evaluateDnsCheck({
        expected,
        found: valid,
        previousState: "securing",
        certReady: false,
      })
    ).toEqual({
      state: "securing",
      lastError: null,
    });
  });

  it("marks records_wrong with a plain-language message for wrong CNAME, wrong TXT, or conflicting A record", () => {
    const wrongCname = evaluateDnsCheck({
      expected,
      found: {
        txtValues: ["schmeide-verify=tok123"],
        cnameValues: ["wrong.example.com"],
        aValues: [],
      },
      previousState: "waiting_records",
    });
    expect(wrongCname.state).toBe("records_wrong");
    expect(wrongCname.lastError).toContain("wrong.example.com");
    expect(wrongCname.lastError).toContain("invoices-abc123.apps.schmeide.com");

    const wrongTxt = evaluateDnsCheck({
      expected,
      found: {
        txtValues: ["schmeide-verify=other-token"],
        cnameValues: ["invoices-abc123.apps.schmeide.com"],
        aValues: [],
      },
      previousState: "waiting_records",
    });
    expect(wrongTxt.state).toBe("records_wrong");
    expect(wrongTxt.lastError).toMatch(/TXT/i);

    const conflictingA = evaluateDnsCheck({
      expected,
      found: {
        txtValues: ["schmeide-verify=tok123"],
        cnameValues: [],
        aValues: ["203.0.113.10"],
      },
      previousState: "waiting_records",
    });
    expect(conflictingA.state).toBe("records_wrong");
    expect(conflictingA.lastError).toContain("203.0.113.10");
  });

  it("marks stopped_working when a previously connected domain loses or breaks its records", () => {
    const missing = evaluateDnsCheck({ expected, found: empty, previousState: "connected" });
    expect(missing.state).toBe("stopped_working");
    expect(missing.lastError).toBeTruthy();

    const changed = evaluateDnsCheck({
      expected,
      found: {
        txtValues: ["schmeide-verify=tok123"],
        cnameValues: ["somewhere-else.example.com"],
        aValues: [],
      },
      previousState: "connected",
    });
    expect(changed.state).toBe("stopped_working");
    expect(changed.lastError).toContain("somewhere-else.example.com");
  });
});

describe("ensureCustomDomainsSchedule", () => {
  it("registers a daily checkCustomDomainsWorkflow schedule and treats already-running as exists", async () => {
    const create = vi.fn().mockResolvedValueOnce(undefined);
    expect(await ensureCustomDomainsSchedule({ create }, "schmeide")).toBe("created");
    expect(create).toHaveBeenCalledWith({
      scheduleId: CUSTOM_DOMAINS_SCHEDULE_ID,
      spec: { intervals: [{ every: "24 hours" }] },
      action: {
        type: "startWorkflow",
        workflowType: "checkCustomDomainsWorkflow",
        taskQueue: "schmeide",
      },
    });

    create.mockRejectedValueOnce(
      new ScheduleAlreadyRunning("already exists", CUSTOM_DOMAINS_SCHEDULE_ID)
    );
    expect(await ensureCustomDomainsSchedule({ create }, "schmeide")).toBe("exists");
  });
});
