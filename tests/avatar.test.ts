// Local-avatar tests (missing-scope round, Dec 10, 2026):
// the DiceBear runtime dependency was replaced with a deterministic
// locally generated SVG. These tests pin the guarantees:
// deterministic output, distinct names differ, empty name renders "?",
// and no network URL appears anywhere in the rendered output.
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import {
  Avatar,
  PersonCell,
  avatarSvg,
  avatarUrl,
  initialsOf,
} from "../src/components/avatar";

// The SVG namespace identifier is literally "http://www.w3.org/2000/svg"
// — an XML identifier, never fetched. Strip it before asserting that no
// real network URL remains.
function withoutSvgNamespace(s: string): string {
  return s.replaceAll('xmlns="http://www.w3.org/2000/svg"', "");
}

function expectNoNetworkUrl(s: string) {
  const stripped = withoutSvgNamespace(s);
  expect(stripped).not.toContain("http");
  expect(stripped).not.toContain("://");
  expect(stripped).not.toContain("dicebear");
  expect(stripped).not.toContain("<img");
  expect(stripped).not.toContain("src=");
}

describe("initialsOf", () => {
  it("takes first + last initials", () => {
    expect(initialsOf("Ada Lovelace")).toBe("AL");
    expect(initialsOf("  mary   jane watson  ")).toBe("MW");
  });

  it("single name gives one initial", () => {
    expect(initialsOf("Madonna")).toBe("M");
  });

  it("empty or blank name gives ?", () => {
    expect(initialsOf("")).toBe("?");
    expect(initialsOf("   ")).toBe("?");
  });
});

describe("avatarSvg (local, deterministic)", () => {
  it("is deterministic for the same name", () => {
    expect(avatarSvg("Ada Lovelace", 32)).toBe(avatarSvg("Ada Lovelace", 32));
    expect(avatarSvg("Ada Lovelace")).toBe(avatarSvg("Ada Lovelace"));
  });

  it("differs for different names", () => {
    expect(avatarSvg("Ada Lovelace", 32)).not.toBe(avatarSvg("Grace Hopper", 32));
    expect(avatarSvg("Ada Lovelace", 32)).not.toBe(avatarSvg("Ada Lovelace-Smith", 32));
  });

  it("renders ? for an empty name, never a blank circle", () => {
    const svg = avatarSvg("", 32);
    expect(svg).toContain("?");
    expect(svg).toContain("<text");
    expect(svg).toContain("<rect");
  });

  it("contains no network URL anywhere", () => {
    for (const name of ["Ada Lovelace", "Grace Hopper", "", "X"]) {
      expectNoNetworkUrl(avatarSvg(name, 32));
    }
  });

  it("uses only redesign-token colours", () => {
    const allowed = ["#EFF7FF", "#0068F5", "#DCFCE7", "#0B2348", "#DCE7F2", "#FFFFFF"];
    for (const name of ["Ada Lovelace", "Grace Hopper", "Alan Turing", "Katherine Johnson", ""]) {
      const svg = avatarSvg(name, 32);
      for (const colour of svg.match(/#[0-9A-Fa-f]{6}/g) ?? []) {
        expect(allowed).toContain(colour.toUpperCase());
      }
    }
  });
});

describe("avatarUrl (local data URI)", () => {
  it("is a data URI, not a network URL", () => {
    const url = avatarUrl("Ada Lovelace");
    expect(url.startsWith("data:image/svg+xml;utf8,")).toBe(true);
    expectNoNetworkUrl(decodeURIComponent(url));
    expect(decodeURIComponent(url)).toContain("AL");
  });

  it("is deterministic for the same name", () => {
    expect(avatarUrl("Grace Hopper")).toBe(avatarUrl("Grace Hopper"));
  });
});

describe("Avatar rendering", () => {
  it("renders initials inline with no img and no network URL", () => {
    const html = renderToStaticMarkup(createElement(Avatar, { name: "Ada Lovelace", size: 32 }));
    expect(html).toContain("AL");
    expect(html).toContain("<svg");
    expectNoNetworkUrl(html);
  });

  it("renders ? for an empty name", () => {
    const html = renderToStaticMarkup(createElement(Avatar, { name: "", size: 32 }));
    expect(html).toContain("?");
    expectNoNetworkUrl(html);
  });

  it("renders deterministically", () => {
    const a = renderToStaticMarkup(createElement(Avatar, { name: "Grace Hopper", size: 40 }));
    const b = renderToStaticMarkup(createElement(Avatar, { name: "Grace Hopper", size: 40 }));
    expect(a).toBe(b);
  });
});

describe("PersonCell rendering", () => {
  it("renders avatar plus name with no network URL", () => {
    const html = renderToStaticMarkup(createElement(PersonCell, { name: "Alan Turing" }));
    expect(html).toContain("Alan Turing");
    expect(html).toContain("AT");
    expect(html).toContain("<svg");
    expectNoNetworkUrl(html);
  });
});
