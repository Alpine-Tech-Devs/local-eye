import { describe, expect, it } from "vitest";

import {
  APP_FEEDBACK_HREF,
  CONTACT_EMAIL,
  EVENT_SUGGESTION_HREF,
  SPONSOR_INQUIRY_HREF,
} from "./ContactActions";

describe("contact links", () => {
  it("uses the event suggestion address and subject", () => {
    expect(CONTACT_EMAIL).toBe("contactus@alpinetechdevs.com");
    expect(EVENT_SUGGESTION_HREF).toBe(
      "mailto:contactus@alpinetechdevs.com?subject=Event%20suggestion",
    );
  });

  it("uses the app feedback address and subject", () => {
    expect(APP_FEEDBACK_HREF).toBe(
      "mailto:contactus@alpinetechdevs.com?subject=App%20feedback",
    );
  });

  it("pre-fills the sponsor inquiry subject and body without plus-encoded spaces", () => {
    const url = new URL(SPONSOR_INQUIRY_HREF);
    expect(url.protocol).toBe("mailto:");
    expect(url.pathname).toBe(CONTACT_EMAIL);
    expect(SPONSOR_INQUIRY_HREF).not.toContain("+");
    expect(url.searchParams.get("subject")).toBe("Community sponsor inquiry");
    expect(url.searchParams.get("body")).toContain("Business name:");
    expect(url.searchParams.get("body")).toContain("Website:");
  });
});
