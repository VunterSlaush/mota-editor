import { describe, expect, it } from "vitest";
import { checkLink } from "./linkCheck";

describe("checkLink", () => {
  it("has nothing to say about an ordinary secure address", () => {
    expect(checkLink("https://auth.example.com/authorize?x=1")).toEqual({
      href: "https://auth.example.com/authorize?x=1",
      host: "auth.example.com",
      warnings: [],
    });
  });

  it("unmasks a name written in look-alike letters", () => {
    // The first letter is a Cyrillic "а".
    const link = checkLink("https://аpple.com/login");
    expect(link?.host).toBe("xn--pple-43d.com");
    expect(link?.href).toContain("xn--pple-43d.com");
    expect(link?.warnings).toHaveLength(1);
  });

  it("says where a link with a disguised prefix really goes", () => {
    const link = checkLink("https://github.com@evil.example/login");
    expect(link?.host).toBe("evil.example");
    expect(link?.warnings[0]).toContain("evil.example");
  });

  it("warns about an unencrypted page, except on this computer", () => {
    expect(checkLink("http://example.com")?.warnings).toHaveLength(1);
    expect(checkLink("http://localhost:3118/callback")?.warnings).toEqual([]);
    expect(checkLink("http://127.0.0.1:3118/callback")?.warnings).toEqual([]);
  });

  it("refuses what is not a web address", () => {
    for (const address of ["", "file:///etc/passwd", "javascript:alert(1)", "nonsense"]) {
      expect(checkLink(address)).toBeNull();
    }
  });
});
