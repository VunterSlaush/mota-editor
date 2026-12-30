import { describe, expect, it } from "vitest";
import { isTrusted, withTrusted } from "./folderTrust";

describe("a trusted folder", () => {
  it("is known however its path is written", () => {
    expect(isTrusted(["C:\\work\\shop"], "c:/work/shop/")).toBe(true);
  });

  it("is another one when only the case differs, where that can be", () => {
    expect(isTrusted(["/home/me/work/shop"], "/home/me/work/Shop")).toBe(false);
    expect(isTrusted(["/home/me/a/b"], "/home/me/a\\b")).toBe(false);
  });

  it("does not vouch for the folders in it, or next to it", () => {
    expect(isTrusted(["/home/me"], "/home/me/Downloads/found")).toBe(false);
    expect(isTrusted(["/work/shop"], "/work/shop-copy")).toBe(false);
  });

  it("is written down once", () => {
    const trusted = withTrusted([], "/work/shop");
    expect(withTrusted(trusted, "/work/shop/")).toBe(trusted);
    expect(withTrusted(trusted, "/work/site")).toEqual(["/work/shop", "/work/site"]);
  });
});
