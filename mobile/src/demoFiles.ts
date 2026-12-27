/** What the demo computer has in its projects. */
export const DEMO_FILES: Readonly<Record<string, string>> = {
  "docs/slides.html": `<!doctype html>
<html><head><title>Why the build failed</title><style>
  body { margin: 0; font: 40px system-ui; background: #101830; color: #fff; overflow: hidden }
  section { display: none; width: 1280px; height: 720px; padding: 80px; box-sizing: border-box }
  section.on { display: block }
  a { color: #8cf }
</style></head><body>
  <section class="on"><h1>Why the build failed</h1><p>One package was missing.</p></section>
  <section><h1>What fixed it</h1><p>Installing it. <a href="https://vite.dev/guide/">The guide</a></p></section>
  <section><h1>What is next</h1><p>A check before every push.</p></section>
<script>
  const slides = [...document.querySelectorAll("section")];
  let at = Number(localStorage.getItem("at") ?? 0);
  const show = (to) => {
    slides[at].classList.remove("on");
    at = Math.min(Math.max(to, 0), slides.length - 1);
    slides[at].classList.add("on");
    localStorage.setItem("at", at);
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "ArrowRight") show(at + 1);
    if (event.key === "ArrowLeft") show(at - 1);
  });
</script></body></html>`,
  "docs/notes.md": `# What was done

- Installed \`vite\`
- See [the slides](slides.html), and \`src/price.ts\`

| Step | Took |
|---|---|
| Install | 4 s |
| Build | 11 s |
`,
  "docs/logo.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect width="200" height="100" rx="20" fill="#4f8cff"/><circle cx="100" cy="50" r="30" fill="#fff"/></svg>`,
  "docs/report.pdf": "%PDF-1.4 stand-in\0",
  "src/price.ts": "const vat = 0.2;\nexport const price = net * (1 + vat);\n",
  "package.json": '{ "name": "shop" }\n',
};
