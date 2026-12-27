import { describe, expect, it } from "vitest";
import { asJpeg, fileToSend, fitWithin, goesAsItIs, LARGEST_FILE } from "./fileToSend";

describe("a picture", () => {
  const screenshot = { type: "image/png", size: 400_000, width: 1320, height: 2400 };

  it("goes as it is when it is small and of a kind agents read", () => {
    expect(goesAsItIs(screenshot)).toBe(true);
    expect(goesAsItIs({ ...screenshot, size: 4_000_000 })).toBe(false);
    expect(goesAsItIs({ ...screenshot, height: 6000 })).toBe(false);
    expect(goesAsItIs({ ...screenshot, type: "image/heic" })).toBe(false);
  });

  it("is made smaller in proportion, and never larger", () => {
    expect(fitWithin(2500, { width: 6000, height: 4000 })).toEqual({
      width: 2500,
      height: 1667,
    });
    expect(fitWithin(2500, { width: 300, height: 200 })).toEqual({
      width: 300,
      height: 200,
    });
  });

  it("is renamed when it becomes another kind of file", () => {
    expect(asJpeg("IMG_0012.HEIC")).toBe("IMG_0012.jpg");
    expect(asJpeg("photo")).toBe("photo.jpg");
  });
});

describe("any other file", () => {
  it("goes whole", async () => {
    const sent = await fileToSend(new File(["hi"], "notes.txt", { type: "text/plain" }));
    expect(sent).toEqual({ name: "notes.txt", data: "aGk=" });
  });

  it("is turned away when it is too large or empty, by name", async () => {
    const large = new File([new Uint8Array(LARGEST_FILE + 1)], "movie.mov");
    await expect(fileToSend(large)).rejects.toThrow(/movie\.mov.*10 MB/);
    await expect(fileToSend(new File([], "nothing.txt"))).rejects.toThrow(/nothing\.txt/);
  });
});
