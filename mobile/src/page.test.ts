import { describe, expect, it } from "vitest";
import { inFrame, isPartOfPage, PagePaths, pageNews, preparePart } from "./page";

describe("inFrame", () => {
  const added = (html: string) =>
    inFrame(html).replace(/<meta[\s\S]*<\/script>/, "[ours]");

  it("puts our part first, but after what decides how a page is read", () => {
    expect(added("<!doctype html><html><head><title>a</title>")).toBe(
      "<!doctype html><html><head>[ours]<title>a</title>",
    );
    expect(added('<!DOCTYPE html>\n<html lang="en">\n<body>hi')).toBe(
      '<!DOCTYPE html>\n<html lang="en">[ours]\n<body>hi',
    );
    expect(added("<!doctype html><p>hi")).toBe("<!doctype html>[ours]<p>hi");
    expect(added("<p>hi")).toBe("[ours]<p>hi");
  });

  it("is not fooled by a header", () => {
    expect(added("<html><body><header>hi</header>")).toBe(
      "<html>[ours]<body><header>hi</header>",
    );
  });

  it("does not take a $ in the page or in our part for something else", () => {
    expect(added("<head>$& $1</head>")).toBe("<head>[ours]$& $1</head>");
  });
});

describe("the parts of a page", () => {
  it("changes only pages", () => {
    const bytes = new TextEncoder().encode("<head>é</head>");
    expect(preparePart("a.svg", bytes)).toBe(bytes);
    const page = new TextDecoder().decode(preparePart("a.html", bytes));
    expect(page).toBe(inFrame("<head>é</head>"));
  });

  it("are not the project's other files", () => {
    for (const part of ["a.css", "b/c.js", "d.woff2", "e.PNG", "next.html"]) {
      expect(isPartOfPage(part), part).toBe(true);
    }
    for (const other of [".env", "id_rsa", "server.pem", "src/main.ts", "app.sqlite"]) {
      expect(isPartOfPage(other), other).toBe(false);
    }
  });
});

describe("pageNews", () => {
  it("believes only what it understands", () => {
    expect(pageNews({ width: 1280, takesKeys: true, link: "https://a.b/" })).toEqual({
      width: 1280,
      takesKeys: true,
      link: "https://a.b/",
    });
    for (const nonsense of [null, "hi", 3, { width: "9", takesKeys: 1, link: {} }]) {
      expect(pageNews(nonsense)).toEqual({});
    }
    expect(pageNews({ width: Number.NaN })).toEqual({});
    expect(pageNews({ width: 1e9 })).toEqual({ width: 3000 });
  });
});

describe("PagePaths", () => {
  it("finds a page's parts next to it", () => {
    const paths = new PagePaths(3, "docs/my deck/index.html");
    expect(paths.address).toBe("3/docs/my%20deck/index.html");
    expect(paths.pathAt("/3/docs/my%20deck/index.html")).toBe("docs/my deck/index.html");
    expect(paths.pathAt("/3/docs/my%20deck/img/a.png")).toBe("docs/my deck/img/a.png");
  });

  it("keeps a whole path whole", () => {
    const paths = new PagePaths(4, "/tmp/deck/index.html");
    expect(paths.address).toBe("4/tmp/deck/index.html");
    expect(paths.pathAt("/4/tmp/deck/a.css")).toBe("/tmp/deck/a.css");
    expect(new PagePaths(5, "C:\\work\\a.html").pathAt("/5/C%3A/work/a.css")).toBe(
      "C:/work/a.css",
    );
  });

  it("knows nothing about another page, or a broken address", () => {
    const paths = new PagePaths(3, "a.html");
    expect(paths.pathAt("/2/a.html")).toBeNull();
    expect(paths.pathAt("/a.css")).toBeNull();
    expect(paths.pathAt("/3/%E0%A4%A")).toBeNull();
  });
});
