import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { SITE_NAME, SITE_TITLE } from "../src/lib/site.ts";

const fixture = (name) => fileURLToPath(new URL("../public/examples/" + name, import.meta.url));
// An iPhone cannot choose a STEP file while the file field names endings.
async function touchFiles() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const touch of [true, false]) {
      const p = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: touch, hasTouch: touch });
      p.setDefaultTimeout(18000);
      await p.goto(root + "compare/?files=1");
      await p.locator(".file-dialog").waitFor();
      const accepted = await p.locator("input[type=file]").evaluateAll((all) => all.map((field) => field.accept));
      assert.equal(accepted.length, 2);
      for (const accept of accepted) assert.equal(accept.split(",").includes(".step"), !touch);
      if (touch) assert.deepEqual(accepted, ["", ""]);
      await p.locator("input[type=file]").first().setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("a") });
      await p.getByText("notes.txt is unsupported.").waitFor();
      await p.close();
    }
    console.log("a touch screen offers all files");
  } finally {
    await browser.close();
  }
}
// The names of three changed files are longer than a phone is wide. They scroll, and the menu stays on the page.
async function previewNames() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    const p = await browser.newPage();
    p.setDefaultTimeout(18000);
    const [old, next] = ["a", "b"].map((c) => c.repeat(40));
    await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      body: readFileSync(fixture(route.request().url().includes(old) ? "arm-v1.urdf" : "arm-v2.urdf")),
    }));
    const link = new URLSearchParams({ repo: "owner/robot", pr: "1", run: "2", base: old, head: next, unit: "mm", t: "0.15", index: "0" });
    for (const name of ["left_shoulder.urdf", "right_shoulder.urdf", "gripper_with_camera.urdf"]) for (const side of ["old", "new"]) link.append(side, name);
    await p.goto(root + "compare/?preview=1#" + link);
    await p.locator(".pr-preview .change").first().waitFor();
    for (const [width, height] of [[320, 640], [390, 660], [660, 390], [1024, 768], [1440, 900]]) {
      await p.setViewportSize({ width, height });
      const right = (part) => p.locator(part).evaluate((el) => el.getBoundingClientRect().right);
      const [names, menu, stage] = [await right(".preview-files"), await right(".mode-select"), await right(".stage")];
      assert.ok(names < menu && menu <= stage + 0.5 && stage <= width, `${width}: names end at ${names}, menu at ${menu}, stage at ${stage}`);
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "preview overflow " + width);
    }
    await p.setViewportSize({ width: 390, height: 660 });
    await p.locator(".preview-files button").last().click();
    await p.locator(".report-title h2").filter({ hasText: "gripper_with_camera.urdf" }).waitFor();
    console.log("the names of the changed files fit on a phone");
  } finally {
    await browser.close();
  }
}
// The CAD kernel never ends on some damaged BREP files. This worker stays silent in the same way.
async function endlessBrep() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  try {
    for (const [type, progress, message] of [
      ["brep", "Reading the new revision…", "The BREP files could not be read in time. One of them may be damaged. Export it again."],
      ["brep", "Comparing revisions…", "Comparison timed out. Try a smaller model."],
      ["step", "Reading the new revision…", "Comparison timed out. Try a smaller model."],
    ]) {
      const p = await browser.newPage();
      p.setDefaultTimeout(18000);
      await p.clock.install();
      await p.route("**/parse-worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: `self.onmessage=()=>self.postMessage({progress:${JSON.stringify(progress)}})` }));
      await p.goto(root + "compare/?files=1");
      for (const i of [0, 1]) await p.locator("input[type=file]").nth(i).setInputFiles({ name: `part-${i}.${type}`, mimeType: "text/plain", buffer: Buffer.from("a") });
      await p.getByRole("button", { name: "Compare in this browser" }).click();
      await p.getByText(progress).waitFor();
      await p.clock.fastForward(115_000);
      await p.waitForTimeout(300);
      assert.equal(await p.getByText("Could not compare.").count(), 0, "it stops too early");
      await p.clock.fastForward(6000);
      await p.getByText("Could not compare. " + message).waitFor();
      await p.close();
    }
    console.log("a BREP file that is never read ends with a reason");
  } finally {
    await browser.close();
  }
}
// Locked-down computers and virtual machines have no 3D graphics. The review does not need them.
async function refusedWebGL() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const open = async (fault) => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    p.setDefaultTimeout(18000);
    await p.addInitScript((fault) => {
      window.fault = fault;
      window.requests = 0;
      const { getContext } = HTMLCanvasElement.prototype;
      HTMLCanvasElement.prototype.getContext = function (kind, ...more) {
        window.requests += /webgl/.test(kind);
        if (/webgl/.test(kind) && window.fault === "refused") return null;
        if (/webgl/.test(kind) && window.fault === "throws") throw new DOMException("Not allowed", "SecurityError");
        return getContext.call(this, kind, ...more);
      };
      if (fault === "other") WebGL2RenderingContext.prototype.getExtension = () => { throw new Error("WebGLExtensions failed"); };
    }, fault);
    await p.goto(root + "compare/?sample=jubilee-groovemount");
    return { p, sentence: p.locator(".viewport [role=status]"), canvas: p.locator(".viewport canvas") };
  };
  try {
    for (const fault of ["refused", "throws"]) {
      const { p, sentence, canvas } = await open(fault);
      await sentence.filter({ hasText: "3D view is not available" }).waitFor();
      await p.locator(".change").first().waitFor();
      // Another mode tries again, and so does another sample.
      const requests = await p.evaluate(() => window.requests);
      await p.getByLabel("Comparison mode").selectOption("overlay");
      await p.waitForFunction((n) => window.requests > n, requests);
      await sentence.waitFor();
      await canvas.waitFor({ state: "detached" });
      await p.evaluate(() => { window.fault = ""; });
      if (fault === "refused") await p.getByLabel("Comparison mode").selectOption("wipe");
      else await p.getByRole("button", { name: "Stealthburner", exact: true }).click();
      await canvas.waitFor();
      await sentence.waitFor({ state: "detached" });
      await p.waitForTimeout(500);
      assert.equal(await sentence.count(), 0);
      await p.close();
    }
    // A fault of our own is not the browser's, whatever its text.
    const { p } = await open("other");
    await p.getByText(/page couldn.t load/i).waitFor();
    assert.equal(await p.getByText("3D view is not available").count(), 0);
    console.log("a refused 3D view is tried again, and other faults show");
  } finally {
    await browser.close();
  }
}
async function withoutWebGL() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--disable-gpu", "--disable-software-rasterizer", "--disable-3d-apis"],
  });
  try {
    const p = await browser.newPage({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
    p.setDefaultTimeout(18000);
    const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const review = async (tabs) => {
      const selected = p.locator(".change[aria-pressed=true]");
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(500); // a sample can open with its change selected
      if (!await selected.count()) await p.locator(".change").first().click();
      await selected.waitFor();
      const sentence = p.locator(".viewport [role=status]");
      assert.equal((await sentence.innerText()).trim(), "3D view is not available in this browser. The list of changes works without it.");
      await p.locator(".review-state select").selectOption("investigate");
      await btn("Filter").click();
      await p.getByLabel("Review status").selectOption("investigate");
      assert.equal(await p.locator(".change").count(), 1);
      await btn("Reset").click();
      for (const name of tabs) {
        await p.getByRole("tab", { name, exact: true }).click();
        assert.ok((await p.locator("[role=tabpanel]").innerText()).trim());
      }
      for (const name of ["Save Markdown ↓", "Save JSON ↓"]) {
        const saved = p.waitForEvent("download");
        await btn(name).click();
        assert.match(readFileSync(await (await saved).path(), "utf8"), /investigate/);
      }
    };
    await p.goto(root + "compare/?sample=voron-tap-r6-r8");
    await review(["Parts", "BOM", "Report"]);
    await btn("Jubilee").click();
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await review(["Parts", "BOM", "Report"]);
    await p.getByRole("button", { name: /Compare files/ }).click();
    for (const [i, name] of ["arm-v1.urdf", "arm-v2.urdf"].entries()) await p.locator("input[type=file]").nth(i).setInputFiles(fixture(name));
    await btn("Compare in this browser").click();
    await p.locator(".file-dialog").waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await review(["Parts", "Report"]);
    // The place of the view holds one sentence, also when every part is hidden.
    await p.getByRole("button", { name: /Compare files/ }).click();
    for (const [i, height] of [1, 2].entries()) await p.locator("input[type=file]").nth(i).setInputFiles({
      name: `tip-${i}.obj`, mimeType: "text/plain", buffer: Buffer.from(`o tip\nv 0 0 0\nv 9 0 0\nv 0 9 0\nv 0 0 ${height}\nf 1 3 2\nf 1 2 4\nf 2 3 4\nf 3 1 4\no foot\nv 50 0 0\nv 59 0 0\nv 50 9 0\nv 50 0 3\nf 5 7 6\nf 5 6 8\nf 6 7 8\nf 7 5 8\n`) });
    await btn("Compare in this browser").click();
    await p.locator(".file-dialog").waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    // Own files open selected. Without a view there is nothing to go closer to, so a click clears.
    await p.locator(".change[aria-pressed=true]").click();
    assert.equal(await p.locator(".change[aria-pressed=true]").count(), 0);
    await p.locator(".change").first().click();
    await btn("Hide").click();
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    await btn("Hide matches").click();
    await p.getByText("Hidden (2)").waitFor({ state: "attached" });
    await btn("Show all").waitFor();
    assert.equal(await p.getByText("All parts hidden").count(), 0);
    assert.equal(await p.locator(".viewport [role=status]").count(), 1);
    // A pull request preview downloads both revisions from GitHub.
    const [old, next] = ["a", "b"].map((c) => c.repeat(40));
    await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      body: readFileSync(fixture(route.request().url().includes(old) ? "arm-v1.urdf" : "arm-v2.urdf")),
    }));
    await p.goto(root + "compare/?preview=1#" + new URLSearchParams({ repo: "owner/robot", pr: "1", run: "2", base: old, head: next,
      unit: "mm", t: "0.15", index: "0", old: "arm.urdf", new: "arm.urdf" }));
    await p.locator(".pr-preview").waitFor();
    await review(["Parts", "Report"]);
    assert.deepEqual(errors, []);
    console.log("the review works without WebGL");
  } finally {
    await browser.close();
  }
}
// A drawing is flat. It is seen from straight above, with lines of the same width at every zoom.
async function drawings() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  // A plate, 200 x 100, with one hole that grows
  const plate = (radius) => ["0", "SECTION", "2", "ENTITIES",
    "0", "LWPOLYLINE", "5", "A", "8", "0", "90", "4", "70", "1", "10", "0", "20", "0", "10", "200", "20", "0", "10", "200", "20", "100", "10", "0", "20", "100",
    "0", "CIRCLE", "5", "B", "8", "0", "10", "50", "20", "50", "40", radius, "0", "ENDSEC", "0", "EOF"].join("\n");
  const [old, next] = ["a", "b"].map((c) => c.repeat(40));
  try {
    for (const deviceScaleFactor of [1, 2]) {
      const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor, reducedMotion: "reduce",
        permissions: ["clipboard-write", "clipboard-read"] });
      p.setDefaultTimeout(18000);
      const btn = (name) => p.getByRole("button", { name, exact: true });
      await p.route("https://raw.githubusercontent.com/**", (route) => route.fulfill({
        headers: { "access-control-allow-origin": "*" }, body: plate(route.request().url().includes(old) ? 10 : 15) }));
      const canvas = p.locator(".viewport canvas");
      const link = async () => {
        await p.waitForTimeout(300);
        await p.locator(".copy-view").click();
        return p.evaluate(() => navigator.clipboard.readText());
      };
      const camera = async (id = "wipe", flat = true) => {
        const url = new URL(await link());
        const cam = new URLSearchParams(url.search + "&" + url.hash.slice(1)).get(id + "Cam").split(",").map(Number);
        const [x, y, distance] = cam.slice(0, 3).map((v, i) => v - cam[i + 3]);
        assert.equal(Math.hypot(x, y) < 0.001 * distance, flat, "from straight above");
        return { distance, target: cam.slice(3, 5) };
      };
      // Where the plate is on the page, and the least width of its lines, both in CSS pixels
      const drawn = async (view = canvas) => {
        await p.waitForTimeout(300);
        const place = await view.boundingBox();
        const found = await p.evaluate(async ([png, scale]) => {
          const image = await createImageBitmap(await (await fetch("data:image/png;base64," + png)).blob());
          const c = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height }).getContext("2d");
          c.drawImage(image, 0, 0);
          const { data, width, height } = c.getImageData(0, 0, image.width, image.height);
          const ink = (x, y) => data[4 * (y * width + x) + 1] / 160; // the green of the lines
          let [left, top, right, bottom] = [width, height, 0, 0];
          for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (ink(x, y) > 0.3) {
            [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
          }
          let line = Infinity; // the lower side of the plate
          for (let x = left + 9; x < right - 9; x++) {
            let sum = 0;
            for (let y = bottom - 5; y < Math.min(height, bottom + 4); y++) sum += ink(x, y);
            line = Math.min(line, sum);
          }
          return [left, top, right, bottom, line].map((v) => v / scale);
        }, [(await view.screenshot()).toString("base64"), deviceScaleFactor]);
        const [left, top, right, bottom, line] = found;
        return { left: place.x + left, top: place.y + top, right: place.x + right, bottom: place.y + bottom, line, place };
      };
      const near = (a, b, by = 2) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
      const url = root + "compare/?preview=1#" + new URLSearchParams({ repo: "owner/plate", pr: "1", run: "2", base: old, head: next,
        unit: "mm", t: "0.15", index: "0", old: "plate.dxf", new: "plate.dxf" });
      await p.goto(url);
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(700);
      if (await btn("Clear selection").count()) await btn("Clear selection").click();
      await p.getByLabel("Comparison mode").selectOption("wipe");
      await btn("Fit").click();
      const start = await drawn(), whole = await camera();
      assert.ok(start.line >= 1, "a line is " + start.line + " pixels wide");
      near(start.right - start.left, start.place.width / 1.06, 4);
      near((start.right - start.left) / (start.bottom - start.top), 2, 0.05);

      // A drag moves it and turns nothing. The wheel keeps what is under the pointer.
      await p.mouse.move(start.left + 60, start.bottom + 30);
      await p.mouse.down();
      await p.mouse.move(start.left + 130, start.bottom + 70, { steps: 5 });
      await p.mouse.up();
      await p.waitForTimeout(700);
      const moved = await drawn();
      near(moved.left - start.left, 70, 3);
      near(moved.top - start.top, 40, 3);
      await camera();
      await p.mouse.move(moved.left, moved.top);
      for (let i = 0; i < 4; i++) await p.mouse.wheel(0, -100);
      await p.mouse.move(0, 0); // the name of the line under the pointer is in the view
      await p.waitForTimeout(700);
      const zoomed = await drawn();
      near(zoomed.left, moved.left, 3);
      near(zoomed.top, moved.top, 3);
      assert.ok((await camera()).distance < 0.9 * whole.distance);
      assert.ok(zoomed.line >= 1);
      await btn("Fit").click();
      near((await drawn()).left, start.left);

      // The arrow keys move the view.
      await p.getByRole("application", { name: /Drawing, arrow keys move/ }).press("ArrowRight");
      assert.ok((await camera()).target[0] > whole.target[0] + 5);
      await btn("Fit").click();

      // Clicking near a line selects it, and what is around it stays in view.
      const scale = (start.right - start.left) / 200;
      await p.mouse.click(start.left + 65 * scale + 4, start.top + 50 * scale);
      await p.locator(".change[aria-pressed=true]").waitFor();
      await p.waitForTimeout(700);
      const { distance } = await camera();
      assert.ok(distance < 0.9 * whole.distance && distance > 0.3 * whole.distance);
      const selected = await link();
      if (await btn("Clear selection").count()) await btn("Clear selection").click();
      await btn("Fit").click();

      for (const [mode, panes] of [["overlay", ["overlay"]], ["split", ["base", "head"]], ["wipe", ["wipe"]]]) {
        await p.getByLabel("Comparison mode").selectOption(mode);
        await p.waitForFunction((n) => document.querySelectorAll(".viewport canvas").length === n, panes.length);
        for (const [i, id] of panes.entries()) {
          const { left, right, line, place } = await drawn(canvas.nth(i));
          near(right - left, place.width / 1.06, 4);
          assert.ok(line >= 1, `${mode}: a line is ${line} pixels wide`);
          await camera(id);
        }
      }

      // A link from before drawings were flat has a camera at the side.
      await p.goto("about:blank");
      await p.goto(selected.replace(/wipeCam=[^&]*/, "wipeCam=" + encodeURIComponent("300,-200,150,100,50,0,0")));
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(700);
      near((await camera()).distance, Math.hypot(200, 250, 150), 1);
      assert.ok((await drawn()).right > 0);

      // A model after a drawing is seen from the side again.
      const plates = [10, 15].map((r) => ({ name: `plate-${r}.dxf`, mimeType: "text/plain", buffer: Buffer.from(plate(r)) }));
      const arms = ["arm-v1.urdf", "arm-v2.urdf"].map(fixture);
      await p.goto(root + "compare/?files=1");
      for (const [pair, name] of [[plates, /Drawing, arrow keys move/], [arms, /3D model, arrow keys turn/], [plates, /Drawing/]]) {
        await p.locator(".file-dialog").waitFor();
        for (const [i, file] of pair.entries()) await p.locator("input[type=file]").nth(i).setInputFiles(file);
        await btn("Compare in this browser").click();
        await p.getByRole("application", { name }).waitFor();
        await camera("wipe", pair === plates);
        await p.getByRole("button", { name: /Compare files/ }).click();
      }
      await p.close();
    }
    console.log("a drawing is seen from straight above");
  } finally {
    await browser.close();
  }
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
    args: ["--no-sandbox", "--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  try {
    const p = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
      acceptDownloads: true,
      permissions: ["clipboard-write", "clipboard-read"],
    });
    const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (request) => {
      const { protocol, origin, hostname, pathname } = new URL(request.url());
      const known = origin === new URL(root).origin || ["api.github.com", "raw.githubusercontent.com", "media.githubusercontent.com"].includes(hostname);
      if (protocol.startsWith("http") && (!known || pathname.includes("insights"))) errors.push(request.url());
    });
    p.setDefaultTimeout(18000);
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const compare = () => btn("Compare in this browser");
    const picker = () => p.locator(".file-dialog");
    const open = async () => {
      await p.getByRole("button", { name: /Compare files/ }).click();
      await picker().waitFor();
    };
    const change = () => p.locator(".change[aria-pressed=true]");
    async function files(a, b) {
      for (const [i, name] of [a, b].entries()) await p.locator("input[type=file]").nth(i).setInputFiles(name);
    }
    const base = fixture("arm-v1.urdf"),
      head = fixture("arm-v2.urdf");
    await p.goto(root);
    await p.getByRole("heading", { level: 1 }).waitFor();
    assert.equal(await p.title(), SITE_TITLE);
    assert.equal(await p.locator(".studio").count(), 0);
    const model = p.locator(".drawing[data-ready] canvas");
    await model.waitFor();
    const marker = p.locator(".leader circle");
    await model.focus();
    await p.keyboard.press("ArrowRight");
    await p.waitForFunction(() => +document.querySelector(".leader circle").getAttribute("cx") > 68);
    const rotated = +(await marker.getAttribute("cx"));
    await p.keyboard.press("=");
    await p.waitForFunction(x => +document.querySelector(".leader circle").getAttribute("cx") > x, rotated);
    await p.keyboard.press("Escape");
    await p.locator(".drawing[data-active]").waitFor({ state: "detached" });
    assert.equal(await p.locator(".email").getAttribute("href"), "mailto:leo.zhang@outlook.com");
    await p.getByRole("heading", { name: "FAQs" }).waitFor();
    assert.equal(await p.getByRole("searchbox").getAttribute("placeholder"), "Search");
    await btn("Before").click();
    await p.getByText("Original position").waitFor();
    await btn("After").click();
    await p.getByText("Moved 19.6 mm · 180°").waitFor();
    assert.ok(await p.locator(".drawing img").evaluateAll(images => images.every(img => img.naturalWidth > 0)));
    await p.getByRole("link", { name: "Formats", exact: true }).click();
    await p.locator("#formats[open] dl").waitFor();
    await p.getByRole("searchbox").fill("work with private repositories");
    assert.equal(await p.locator(".answers details").count(), 1);
    await p.locator(".answers details p").waitFor();
    await p.getByRole("searchbox").fill("0.15 mm");
    await p.locator(".answers details[open] p").filter({ hasText: "threshold" }).waitFor();
    const repo = "https://github.com/Leo-Zh9/compair";
    const hrefs = (links) => links.evaluateAll((all) => all.map((a) => a.href));
    await p.getByRole("searchbox").fill(SITE_NAME + " free");
    assert.match(await p.locator(".answers details[open] p").textContent(), /MIT licensed and needs no account/);
    assert.match(await p.locator(".answers details[open] p").textContent(), /occt-import-js with Open CASCADE/);
    const links = await hrefs(p.locator(".answers a")), reader = links.pop();
    assert.deepEqual(links, [repo, repo + "/blob/main/docs/github-review.md", repo + "/blob/main/LICENSE"]);
    assert.match(await (await p.request.get(reader)).text(), /LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/);
    await p.getByRole("searchbox").fill("What files");
    assert.deepEqual(await hrefs(p.locator(".answers a")), [repo + "/blob/main/docs/formats.md"]);
    await p.getByRole("searchbox").fill("nomatch");
    await btn("Clear search").click();
    for (const width of [320, 390, 800, 1024, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "home overflow " + width);
    }
    await btn("GitHub setup").click();
    const downloaded = p.waitForEvent("download");
    await p.getByRole("link", { name: "Download file ↓" }).click();
    assert.equal((await downloaded).suggestedFilename(), "cad-review.yml");
    await p.getByText("View workflow", { exact: true }).click();
    assert.match(await p.locator("pre code").textContent(), /Leo-Zh9\/compair@[a-f0-9]{40}/);
    assert.deepEqual(await hrefs(p.locator(".setup .workflow-note a")), [repo + "/blob/main/docs/github-review.md", repo]);
    const detail = p.getByLabel("PR comment", { exact: false });
    assert.equal(await detail.inputValue(), "standard");
    for (const mode of ["quiet", "brief", "full", "standard"]) {
      await detail.selectOption(mode);
      const yaml = await p.locator("pre code").textContent();
      assert.ok(yaml.includes("cancel-in-progress: true") && yaml.includes("timeout-minutes: 60\n    env:\n      DATUM_TIME_LIMIT: 3300\n"));
      assert.equal(yaml.includes("pull-requests: write"), mode !== "quiet");
      assert.equal(await p.getByText("uses it only for this comment.").count(), mode === "quiet" ? 0 : 1);
      assert.ok(yaml.includes(mode === "quiet" ? 'comment: "false"' : "comment-detail: " + mode));
      assert.equal(
        decodeURIComponent((await p.getByRole("link", { name: "Download file ↓" }).getAttribute("href")).split(",").slice(1).join(",")),
        yaml + "\n",
      );
    }
    await btn("Close").click();
    await p.waitForFunction(() => !location.search);
    const setup = p.locator("dialog.setup");
    const inSetup = async (address, opened) => {
      await p.waitForFunction((url) => location.href === url, address);
      await setup.waitFor({ state: opened ? "visible" : "hidden" });
    };
    const voron = root + "compare/?sample=voron-tap-r6-r8&view=wipe&change=79&hide=3";
    for (const [address, open] of [[root, root + "?setup=1"], [root + "#faq", root + "?setup=1#faq"], [voron, voron + "&setup=1"]]) {
      await p.goto("about:blank");
      await p.goto(address);
      if (address === voron) await p.locator(".change[aria-pressed=true]").waitFor();
      await btn("GitHub setup").click();
      await inSetup(open, true);
      await btn("Close").click();
      await inSetup(address, false);
      await p.goForward();
      await inSetup(open, true);
      await p.goBack();
      await inSetup(address, false);
      await btn("GitHub setup").click();
      await inSetup(open, true);
      await p.reload();
      await inSetup(open, true);
      await p.keyboard.press("Escape");
      await inSetup(address, false);
      if (address === voron) await p.locator(".change[aria-pressed=true]").waitFor();
      await p.goto("about:blank");
      await p.goto(open);
      await inSetup(open, true);
      await btn("Close").click();
      await inSetup(address, false);
    }
    // Another sample was chosen in between. Forward and Back show the one that the address names.
    await p.goto(voron);
    await btn("GitHub setup").click();
    await inSetup(voron + "&setup=1", true);
    await btn("Close").click();
    await inSetup(voron, false);
    await btn("Stealthburner").click();
    const other = root + "compare/?sample=stealthburner-cw2";
    const shows = (name) => p.locator(".models button[aria-pressed=true]").filter({ hasText: name }).waitFor();
    await p.goForward();
    await inSetup(voron + "&setup=1", true);
    await shows("Voron Tap");
    await p.goBack();
    await inSetup(other, false);
    await shows("Stealthburner");
    await p.goto(root + "compare/?setup=1");
    await inSetup(root + "compare/?sample=jubilee-groovemount&setup=1", true);
    await btn("Close").click();
    await inSetup(root + "compare/?sample=jubilee-groovemount", false);
    await p.goto(root + "compare/?files=1&setup=1");
    await picker().waitFor();
    await inSetup(root + "compare/?files=1", false);
    await p.goto(root);
    console.log("Homepage, workflow settings and downloads passed");
    await p.getByRole("link", { name: "Explore sample" }).click();
    await p.locator("canvas").first().waitFor();
    assert.ok(p.url().includes("compare/?sample=jubilee-groovemount"));
    await p.getByRole("link", { name: SITE_NAME + " home" }).click();
    await p.getByRole("link", { name: "Compare files" }).click();
    await picker().waitFor();
    await files({ name: "old.obj", mimeType: "text/plain", buffer: Buffer.from("abc") }, head);
    assert.equal(await compare().isDisabled(), true);
    await p.getByText(/Select two 3D/).waitFor();
    await btn("Remove old revision").click();
    assert.equal(await p.locator(".file-name").count(), 1);
    await files(base, head);
    await btn("Swap revisions").click();
    assert.equal(await p.locator(".file-name").first().textContent(), "arm-v2.urdf");
    await btn("Swap revisions").click();
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.locator(".change").filter({ hasText: "mass" }).click();
    for (const action of ["X-ray", "Hide", "Isolate"]) assert.ok(await btn(action).isVisible());
    const mass = p.locator(".change").filter({ hasText: "mass" });
    assert.match(await change().textContent(), /Before 0.60After 0.82/);
    await mass.click();
    assert.equal(await change().count(), 0);
    await mass.click();
    await p.keyboard.press("Escape");
    assert.equal(await change().count(), 0);
    for (const action of ["X-ray", "Hide", "Isolate"]) assert.ok(!await btn(action).isVisible());
    assert.ok(await btn("Fit").isVisible());
    await mass.click();
    await btn("Clear selection").click();
    assert.equal(await change().count(), 0);
    await mass.click();
    // Firefox can leave this a fraction of a pixel narrower than its word.
    assert.equal(await p.locator(".evidence summary").first().evaluate((summary) => {
      const { height, width } = summary.getBoundingClientRect();
      summary.style.width = width - 1 + "px";
      const word = document.createRange();
      word.selectNodeContents(summary);
      const lines = new Set([...word.getClientRects()].map((line) => line.top)).size;
      summary.style.width = "";
      return height && lines;
    }), 1, "Details breaks inside the word");
    await p.locator(".review-state select").selectOption("investigate");
    await p.getByRole("tab", { name: "Report", exact: true }).click();
    const exported = p.waitForEvent("download");
    await btn("Save JSON ↓").click();
    const d = await exported,
      stream = await d.createReadStream();
    let raw = "";
    for await (const chunk of stream) raw += chunk.toString();
    const json = JSON.parse(raw);
    assert.ok(Object.values(json.review).includes("investigate"));
    console.log("pair validation, swap and review export passed");
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    const previousTitle = await p.locator(".report-title h2").textContent();
    await open();
    await files(
      ...["old.obj", "new.obj"].map((name) => ({ name, mimeType: "text/plain", buffer: Buffer.from("# empty scene") })),
    );
    await compare().click();
    await p.getByText(/Could not compare/).waitFor();
    assert.equal(await p.locator("canvas").count(), 1);
    assert.equal(await p.locator(".report-title h2").textContent(), previousTitle);
    const threshold = await p.getByLabel("Surface threshold (mm)").boundingBox();
    await p.mouse.move(threshold.x + threshold.width / 2, threshold.y + threshold.height / 2);
    await p.mouse.down();
    await p.mouse.move(5, 5, { steps: 5 });
    await p.mouse.up();
    await p.waitForTimeout(200);
    assert.ok(await picker().isVisible(), "selecting text in a field closes the window");
    await btn("Close").click();
    assert.equal(await p.locator(".review-state select").inputValue(), "investigate");
    console.log("failed imports preserve the current review");
    await open();
    await files(base, head);
    await p.route("**/parse-worker.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: "self.onmessage=()=>{}" }),
    );
    await compare().click();
    const beside = () => p.mouse.click(5, 5);
    for (const cancel of [() => btn("Cancel comparison").click(), () => p.keyboard.press("Escape")]) {
      await btn("Cancel comparison").waitFor();
      await beside();
      await p.waitForTimeout(200);
      assert.ok(await btn("Comparing…").isVisible(), "a click beside the window cancels");
      await cancel();
      await picker().waitFor({ state: "hidden" });
      assert.equal(await p.locator(".report-title h2").textContent(), previousTitle);
      await open();
      assert.equal(await compare().isEnabled(), true);
      await compare().click();
    }
    await btn("Cancel comparison").click();
    await p.unroute("**/parse-worker.js");
    await open();
    await btn("Remove old revision").click();
    await btn("Remove new revision").click();
    await p.route("**/examples/*", () => {}); // never answers
    await btn("Try a robot arm comparison").click();
    await btn("Loading example…").waitFor();
    await beside();
    await p.waitForTimeout(200);
    assert.ok(await picker().isVisible(), "a click beside the window stops the example");
    await btn("Close").click();
    await p.unroute("**/examples/*");
    await open();
    await beside();
    await picker().waitFor({ state: "hidden" });
    console.log("cancelled comparisons preserve the current review");
    await open();
    await files(base, base);
    await compare().click();
    await p.getByText("Both files are the same, byte for byte.").first().waitFor();
    console.log("the same file twice is said");
    // The same plate in another unit: the hint offers the unit that fits, and one click compares with it.
    const inUnit = (unit) => ({ name: `plate-${unit}.obj`, mimeType: "text/plain", buffer: Buffer.from("o plate\n" +
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${(i & 1) * 80 / unit} ${(i & 2) * 30 / unit} ${(i & 4) / unit}\n`).join("") +
      ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 7 8 4", "1 5 7 3", "2 4 8 6"].map((f) => `f ${f}\n`).join("")) });
    await open();
    await files(inUnit(1), inUnit(1000));
    await compare().click();
    await btn("Compare with the new file in meters").click();
    await btn("Compare with the new file in meters").waitFor({ state: "detached" });
    await picker().waitFor({ state: "hidden" });
    assert.equal(await p.locator(".change").count(), 0, "the same plate still differs");
    assert.equal(await p.evaluate(() => document.activeElement.id), "result", "the keyboard focus is lost");
    await open();
    assert.equal(await p.getByLabel("New units").inputValue(), "m");
    assert.equal(await p.getByLabel("Old units").inputValue(), "mm");
    await p.getByLabel("New units").selectOption("mm");
    await btn("Close").click();
    console.log("a hint about units offers the unit that fits");
    await btn("Voron Tap").click();
    await p.getByText("66 design changes · 5 to verify").waitFor();
    await btn("Filter").click();
    await p.getByLabel("Change type").selectOption("geometry_modified");
    await p.locator(".change").filter({ hasText: "OPB970" }).click();
    const related = p.locator(".related-change button");
    const swatch = () => p.locator(".model-caption i").evaluate(el => el.style.backgroundColor);
    const shapeColor = await swatch();
    await btn("Change colors").click();
    const reshaped = p.getByLabel("Reshaped", { exact: true });
    await reshaped.fill("#151515");
    assert.ok(await btn("Apply").isDisabled());
    await reshaped.fill("#83caff");
    await btn("Apply").click();
    assert.equal(await swatch(), "rgb(131, 202, 255)");
    assert.equal(await change().locator("i").evaluate(el => el.style.backgroundColor), await swatch());
    await btn("Change colors").click();
    await btn("Restore defaults").click();
    await btn("Apply").click();
    assert.equal(await swatch(), shapeColor);
    await p.locator(".review-state select").selectOption("investigate");
    await related.click();
    assert.match(await change().textContent(), /Moved|Turned/);
    assert.notEqual(await swatch(), shapeColor);
    assert.equal(await p.locator(".review-state select").inputValue(), "");
    await related.click();
    assert.equal(await swatch(), shapeColor);
    assert.equal(await p.locator(".review-state select").inputValue(), "investigate");
    await change().click();
    assert.equal(await change().count(), 0);
    console.log("multiple changes keep separate colors and review decisions");
    await p.getByLabel("Change type").selectOption("unresolved_identity");
    assert.equal(await p.locator(".change").count(), 5);
    await p.locator(".change").first().click();
    assert.equal(await p.locator(".review-state option[value=accepted]").evaluate((opt) => opt.disabled), true);
    await btn("Reset").click();
    await btn("Jubilee").click();
    await change().filter({ hasText: "Hotend fan" }).waitFor();
    await p.locator(".revisions input").fill("50");
    await p.waitForTimeout(180);
    const divider = p.locator(".wipe-divider");
    await divider.waitFor();
    const point = await divider.boundingBox();
    await p.mouse.move(point.x + point.width / 2, point.y + point.height / 2);
    await p.mouse.down();
    await p.mouse.move(point.x + point.width / 2 + 100, point.y + point.height / 2, { steps: 5 });
    await p.mouse.up();
    const value = Number(await p.locator(".revisions input").inputValue());
    assert.ok(value < 45 && value > 5);
    await p.getByLabel("Comparison mode").selectOption("split");
    await p.waitForFunction(() => document.querySelectorAll("canvas").length === 2);
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.waitForFunction(() => document.querySelectorAll("canvas").length === 1);
    console.log("divider and comparison modes passed");
    const camera = async (id = "overlay") => {
      let found;
      // A new canvas is on the page a moment before its view is ready.
      for (let i = 0; i < 50 && !found; i++) {
        if (i) await p.waitForTimeout(100);
        await p.locator(".copy-view").click();
        const url = new URL(await p.evaluate(() => navigator.clipboard.readText()));
        found = new URLSearchParams(url.search + "&" + url.hash.slice(1)).get(id + "Cam");
      }
      const cam = found.split(",").map(Number);
      const [x, y, z] = cam.slice(0, 3).map((v, i) => v - cam[i + 3]);
      return { x, y, z, distance: Math.hypot(x, y, z), side: Math.atan2(y, x), target: cam.slice(3, 6) };
    };
    const cameraDistance = async (deltaY) => {
      if (deltaY) await p.locator("canvas").evaluate((canvas, deltaY) => {
        for (let i = 0; i < 40; i++) {
          canvas.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true }));
        }
      }, deltaY);
      return (await camera()).distance;
    };
    await camera();
    await btn("Fit").click();
    const fitDistance = await cameraDistance(0);
    const near = await cameraDistance(-100);
    const far = await cameraDistance(100);
    assert.ok(near >= fitDistance * .399 && near < fitDistance * .65);
    assert.ok(Math.abs(far / fitDistance - 1.8) < .001);
    await btn("Fit").click();
    assert.ok(Math.abs(await cameraDistance(0) - fitDistance) < .001);
    console.log("camera stays within the fit range");
    // The model has the keys of the one on the home page, in every view mode.
    const viewer = p.getByRole("application", { name: /3D model, arrow keys turn, plus and minus zoom/ });
    const close = (a, b) => Math.abs(a - b) < 0.001 * Math.max(1, Math.abs(b));
    const mode = p.getByLabel("Comparison mode");
    for (const [name, panes] of [["overlay", ["overlay"]], ["wipe", ["wipe"]], ["split", ["base", "head"]]]) {
      await mode.selectOption(name);
      await p.waitForFunction((n) => document.querySelectorAll(".viewport canvas").length === n, panes.length);
      await btn("Fit").click();
      await p.waitForTimeout(200);
      for (const [i, pane] of panes.entries()) {
        const model = viewer.nth(i);
        const start = await camera(pane);
        await model.press("ArrowRight");
        const turned = await camera(pane);
        assert.ok(close(turned.distance, start.distance) && close(turned.z, start.z));
        assert.ok(Math.abs(Math.sin(turned.side - start.side + Math.PI / 12)) < 0.001, name + " does not turn");
        if (panes.length > 1) assert.deepEqual(await camera(panes[1 - i]), turned);
        await model.press("ArrowLeft");
        await model.press("ArrowUp");
        assert.ok((await camera(pane)).z < start.z);
        await model.press("ArrowDown");
        await model.press("+");
        assert.ok(close((await camera(pane)).distance, start.distance * 0.9));
        await model.press("-");
        const back = await camera(pane);
        for (const axis of ["x", "y", "z"]) assert.ok(Math.abs(back[axis] - start[axis]) < 0.001 * start.distance);
        await model.press("ArrowRight");
        await model.press("Home");
        assert.ok(close((await camera(pane)).side, start.side));
      }
    }
    await mode.selectOption("wipe");
    if (await change().count()) await p.keyboard.press("Escape");
    await p.locator(".change").first().click();
    await p.waitForTimeout(300);
    const chosen = await camera("wipe");
    await mode.focus();
    await p.keyboard.press("Tab");
    assert.equal(await viewer.evaluate((el) => el === document.activeElement), true);
    assert.equal(await viewer.evaluate((el) => getComputedStyle(el).outlineStyle), "solid");
    await p.keyboard.press("Tab");
    assert.equal(await viewer.evaluate((el) => el === document.activeElement), false);
    const sweep = p.locator(".revisions input");
    const position = Number(await sweep.inputValue());
    await sweep.press(position > 50 ? "ArrowLeft" : "ArrowRight");
    assert.notEqual(Number(await sweep.inputValue()), position);
    assert.deepEqual(await camera("wipe"), chosen);
    await viewer.press("Escape");
    assert.equal(await change().count(), 0);
    // Taking hold of the model right after a selection, before the camera has set off, keeps it where it is.
    await p.waitForTimeout(300);
    const held = await camera("wipe");
    await p.evaluate(async () => {
      document.querySelector(".change").click();
      await null; // React has shown the selection
      document.querySelector(".viewport canvas").dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true }));
    });
    await p.waitForTimeout(300);
    assert.equal(await change().count(), 1);
    assert.deepEqual((await camera("wipe")).target, held.target);
    await p.keyboard.press("Escape");
    await mode.selectOption("overlay");
    console.log("the model turns and zooms with the keyboard");
    const combined = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c13_combined/${side}.step`, import.meta.url));
    await open();
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.getByText("5 design changes", { exact: true }).waitFor();
    const isFirst = async () => assert.equal(await p.locator(".change").first().getAttribute("aria-pressed"), "true");
    await change().waitFor();
    await isFirst();
    // The part with the change is framed first. One click on it goes closer to the change.
    const closer = async (press) => {
      await p.waitForTimeout(500);
      const opened = await camera("wipe");
      await press();
      await p.waitForTimeout(500);
      assert.equal(await change().count(), 1, "the first click clears the selection");
      const near = await camera("wipe");
      assert.ok(near.distance < opened.distance * 0.95, "the first click does not go closer");
      await btn("Fit").click();
      assert.ok(opened.distance < (await camera("wipe")).distance / 2, "the part with the first change is not framed");
      return near;
    };
    const { distance: closest } = await closer(() => change().click());
    assert.equal(await btn("X-ray").getAttribute("aria-pressed"), "true");
    await p.keyboard.press("Escape");
    assert.equal(await change().count(), 0);
    await p.locator(".copy-view").click();
    const unselected = await p.evaluate(() => navigator.clipboard.readText());
    await p.goto(unselected);
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.locator(".change").first().waitFor();
    assert.equal(await change().count(), 0, "a link keeps its own view");
    const slider = p.locator(".revisions input");
    const pick = (name) => p.locator(".change").filter({ hasText: name }).first().click();
    const at = (value) => p.waitForFunction((v) => document.querySelector(".revisions input").value === v, value);
    await pick("Leg tube");
    await at("0");
    await pick("Linear rail");
    await at("100");
    await p.waitForTimeout(1000);
    const followed = await camera("wipe");
    await slider.fill("0");
    await p.waitForTimeout(500);
    assert.deepEqual(await camera("wipe"), followed, "the slider moves the camera away from a moved part");
    await slider.fill("60");
    await pick("Leg tube");
    await at("0");
    await btn("Clear selection").click();
    await at("60");
    await pick("Leg tube");
    await at("0");
    await btn("Fit").click();
    await p.waitForTimeout(500);
    const view = await p.locator("canvas").boundingBox();
    await p.mouse.click(view.x + view.width / 2, view.y + view.height / 2);
    await p.locator(".model-caption").filter({ hasText: /plate/i }).waitFor();
    await at("60");
    await pick("Leg tube");
    await at("0");
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    await p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: /linear.rail/i }).first().click();
    await at("60");
    await p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: /Old.*leg.tube/is }).first().click();
    await at("0");
    await p.locator(".copy-view").click();
    const link = await p.evaluate(() => navigator.clipboard.readText());
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await pick("Leg tube");
    await slider.fill("60");
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await at("0");
    // A click or a key that comes before the view is not lost: while its code loads, or while it has no size yet.
    let pressed, release;
    const hold = () => { pressed = new Promise((done) => { release = done; }); };
    hold();
    const anyScript = /_next\/static\/.*\.js/;
    await p.route(anyScript, async (route) => {
      const response = await route.fetch();
      if ((await response.text()).includes("arrow keys turn")) await pressed;
      await route.fulfill({ response });
    });
    const resting = async () => {
      for (let before, now = await camera("wipe"); ; before = now, now = await camera("wipe")) {
        if (before?.distance === now.distance) return now;
        await p.waitForTimeout(500);
      }
    };
    const pressEarly = async (press) => {
      await press();
      assert.equal(await p.locator(".viewport canvas[data-engine]").count(), 0, "the view is there already");
      release();
      await p.locator(".viewport canvas[data-engine]").waitFor();
      const near = await resting();
      assert.equal(await change().count(), 1, "the click clears the selection");
      await btn("Fit").click();
      assert.ok(near.distance < (await resting()).distance * 0.95, "the selected change is not framed");
      return near;
    };
    const slow = () => {
      const { ResizeObserver } = window;
      window.ResizeObserver = class extends ResizeObserver {
        constructor(run) { super((...all) => setTimeout(() => run(...all), 1000)); }
      };
    };
    await p.goto(root + "compare/?sample=jubilee-groovemount&view=wipe&pos=100&change=0");
    await pressEarly(() => p.locator(".change").filter({ hasText: "Hotend fan" }).press("Enter"));
    await p.evaluate(slow);
    await btn("Stealthburner").click();
    await pressEarly(() => p.locator(".change[aria-pressed=false]").first().click());
    const compareSlowly = async () => {
      await p.goto(root + "compare/?files=1");
      await p.evaluate(slow);
      await files(combined("base"), combined("head"));
      await compare().click();
      await change().waitFor();
    };
    await compareSlowly();
    assert.ok(Math.abs((await pressEarly(() => change().click())).distance / closest - 1) < 0.01, "the click does not go closer");
    // Of several, the last one wins.
    for (const presses of [[change(), btn("Isolate")], [change(), btn("Fit")], [btn("Fit")]]) {
      hold();
      await compareSlowly();
      for (const one of presses) await one.click();
      assert.equal(await p.locator(".viewport canvas[data-engine]").count(), 0, "the view is there already");
      release();
      await p.locator(".viewport canvas[data-engine]").waitFor();
      const { distance } = await resting();
      await btn("Fit").click();
      assert.ok(Math.abs(distance / (await resting()).distance - 1) < 0.001, "Isolate or Fit is lost");
    }
    await p.unroute(anyScript);
    console.log("a click before the view is there is not lost");
    await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&pos=0&change=77");
    const overlap = p.locator(".related-change").filter({ hasText: "Overlaps" }).getByRole("button");
    await overlap.click();
    await at("100");
    await overlap.click();
    await at("0");
    await p.goto(link);
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await at("0");
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await pick("Linear rail");
    await at("100");
    console.log("the slider returns to the reader's position after a part of one revision");
    // Only these parts are shown, as the copied link says. None: the whole model.
    const alone = async () => {
      await p.locator(".copy-view").click();
      const view = new URLSearchParams(new URL(await p.evaluate(() => navigator.clipboard.readText())).hash.slice(1));
      return view.has("hide") ? "hide" : view.get("only");
    };
    const caption = (text) => p.locator(".model-caption").filter({ hasText: text }).waitFor();
    if (!(await change().filter({ hasText: "Nema17 motor" }).count())) await pick("Nema17 motor");
    await btn("Isolate").click();
    const motor = await alone();
    assert.match(motor, /^\d+$/);
    await p.locator(".placements").getByRole("button", { name: "2", exact: true }).click();
    const second = await alone();
    assert.match(second, /^\d+$/);
    assert.notEqual(second, motor, "the other placement is not shown");
    await p.locator(".placements").getByRole("button", { name: "1", exact: true }).click();
    assert.equal(await alone(), motor);
    await p.waitForTimeout(500);
    const before = await camera("wipe");
    await pick("Linear rail");
    await caption(/^moved: Linear rail$/);
    const rail = await alone();
    assert.match(rail, /^\d+$/);
    assert.notEqual(rail, motor);
    await p.waitForTimeout(500);
    assert.notDeepEqual(await camera("wipe"), before, "the next part is not framed");
    await btn("Clear selection").click();
    assert.equal(await alone(), rail);
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    await p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: /motor/i }).first().click();
    const twin = await alone();
    assert.match(twin, /^\d+$/);
    assert.notEqual(twin, rail);
    await p.evaluate(() => navigator.clipboard.readText()).then((url) => p.goto(url));
    await files(combined("base"), combined("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    assert.equal(await alone(), twin);
    await pick("Linear rail");
    assert.equal(await alone(), rail, "a copied link does not go on to the next part");
    await btn("Show all").click();
    assert.equal(await alone(), null);
    await btn("Isolate").click();
    await pick("Nema17 motor");
    assert.equal(await alone(), motor);
    await btn("Hide").click();
    await pick("Linear rail");
    await pick("Nema17 motor");
    await caption(/^Hidden · /);
    assert.equal(await alone(), rail);
    await btn("Show").click();
    assert.equal((await alone()).split(",").length, 2);
    await btn("Show all").click();
    await btn("Isolate").click();
    await pick("Linear rail");
    await btn("Undo").click();
    assert.equal(await alone(), null);
    console.log("after Isolate the next part is shown alone");
    const desktop = p.viewportSize();
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(root + "compare/?files=1");
    await files(combined("base"), combined("head"));
    await compare().click();
    await change().waitFor();
    await isFirst();
    const [next, list] = [await p.locator(".change").nth(1).boundingBox(), await p.locator(".changes").boundingBox()];
    assert.ok(next.y + next.height <= list.y + list.height, "the first change hides the list");
    await closer(() => p.locator(".viewport canvas").click());
    const text = await readFile(base, "utf8");
    await open();
    await files(...["same-1.urdf", "same-2.urdf"].map((name) => ({ name, mimeType: "text/xml", buffer: Buffer.from(text) })));
    await compare().click();
    await p.getByText(/No changes detected in compared data\./).waitFor();
    await p.getByText(/not the contents of external meshes/).waitFor();
    assert.equal(await btn("Clear selection").count(), 0);
    await p.setViewportSize(desktop);
    // Every line of a drawing is a part, so the whole sheet is framed. One click goes to the line, the next one clears.
    const line = (...at) => "0\nLINE\n8\n0\n" + at.map((v, i) => `${["10", "20", "11", "21"][i]}\n${v}\n`).join("");
    const sheet = (r) => ({ name: `sheet-${r}.dxf`, mimeType: "text/plain", buffer: Buffer.from("0\nSECTION\n2\nENTITIES\n" +
      line(0, 0, 200, 0) + line(200, 0, 200, 120) + line(200, 120, 0, 120) + line(0, 120, 0, 0) +
      `0\nCIRCLE\n8\n0\n10\n60\n20\n60\n40\n${r}\n0\nENDSEC\n0\nEOF\n`) });
    const openWhole = async (old, next, clicks) => {
      await open();
      await files(old, next);
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await change().waitFor();
      await p.waitForTimeout(500);
      const start = await camera("wipe");
      for (let left = clicks; left; left--) {
        await change().click();
        await p.waitForTimeout(500);
        assert.equal(await change().count(), left > 1 ? 1 : 0, "a click that does nothing");
        if (left > 1) assert.ok((await camera("wipe")).distance < start.distance * 0.95, "the click does not go closer");
      }
      return start.distance / (await camera("wipe")).distance; // cleared, so this is the whole model
    };
    assert.ok(Math.abs(await openWhole(sheet(5), sheet(6), 2) - 1) < 0.01, "the drawing is not framed as a whole");
    // A hole of 1 mm on this sheet of 200 mm: one click goes near enough to see it.
    await open();
    await files(sheet(0.5), sheet(0.6));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(500);
    const wholeSheet = await camera("wipe");
    await change().click();
    await p.waitForTimeout(500);
    assert.ok((await camera("wipe")).distance < wholeSheet.distance / 5, "a small hole stays small");
    assert.ok(await openWhole(base, head, 1) <= 1.001, "farther away than the whole model");
    console.log("own files open on their first change");
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    assert.equal(await p.locator(".section-heading").count(), 0);
    // A small block is added behind a rib of the same part, seen from the front.
    const block = (n, [x, y, z], [a, b, c]) =>
      [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `v ${x + (i & 1 ? a : 0)} ${y + (i & 2 ? b : 0)} ${z + (i & 4 ? c : 0)}\n`).join("") +
      ["1 3 4 2", "5 6 8 7", "1 2 6 5", "3 7 8 4", "1 5 7 3", "2 4 8 6"]
        .map((f) => "f " + f.split(" ").map((i) => +i + 8 * n).join(" ") + "\n").join("");
    // How much of the view is marked, the middle of what is red, and the color at one point.
    const look = async (point = [0, 0]) => {
      const image = (await p.locator(".viewport canvas").screenshot()).toString("base64");
      return p.evaluate(async ([image, [x, y]]) => {
        const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + image)).blob());
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        context.drawImage(bitmap, 0, 0);
        const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
        let count = 0;
        const red = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] <= data[i + 2] * 1.4 || data[i] <= 60) continue;
          count++;
          if (data[i + 1] > data[i + 2] * 1.2) continue;
          red[0] += (i / 4) % bitmap.width;
          red[1] += Math.floor(i / 4 / bitmap.width);
          red[2]++;
        }
        return {
          marked: count / (data.length / 4),
          red: red[2] ? [red[0] / red[2], red[1] / red[2]].map(Math.round) : null,
          color: [...context.getImageData(x, y, 1, 1).data.slice(0, 3)],
        };
      }, [image, point]);
    };
    // Selects the first change between two revisions and says how much of the view is marked.
    const select = async (before, after) => {
      await open();
      await files(...[before, after].map((text, i) =>
        ({ name: `rib-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await btn("Clear selection").click(); // own files open selected
      await p.getByLabel("Comparison mode").selectOption("overlay");
      await p.locator(".change").first().click();
      await p.waitForTimeout(300);
      return (await look()).marked;
    };
    const stl = (obj) => { // the same triangles as a mesh without parts
      const at = [...obj.matchAll(/^v (.+)$/gm)].map((m) => m[1]);
      const triangle = (f) => "facet normal 0 0 0\nouter loop\n" + f.map((i) => `vertex ${at[i - 1]}\n`).join("") + "endloop\nendfacet\n";
      return "solid x\n" + [...obj.matchAll(/^f (\S+) (\S+) (\S+) (\S+)$/gm)]
        .map(([, a, b, c, d]) => triangle([a, b, c]) + triangle([a, c, d])).join("") + "endsolid x\n";
    };
    const plate = "o plate\n" + block(0, [0, 0, 0], [80, 80, 4]), rib = block(1, [0, 30, 4], [80, 4, 24]);
    const added = block(2, [38, 38, 4], [4, 4, 4]);
    const along = ({ x, y, z, distance }) => [x, y, z].map((v) => v / distance);
    const apart = (a, b) => Math.hypot(...along(a).map((v, i) => v - along(b)[i]));
    const share = await select(plate + rib, plate + rib + added);
    assert.ok(share > 0.01, "the selected change is hidden: " + share);
    const turned = await camera();
    await cameraDistance(100);
    const farthest = await cameraDistance(100);
    await btn("Fit").click();
    const whole = await camera();
    assert.ok(farthest >= whole.distance, "zooming out stops before the whole part");
    assert.ok(apart(turned, whole) > 0.1);
    // A file with one part opens on the whole model, from a side that shows a change that is not small.
    await open();
    const larger = block(2, [34, 38, 4], [12, 12, 12]);
    await files(...[plate + rib, plate + rib + larger].map((text, i) =>
      ({ name: `one-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(500);
    const start = await camera("wipe");
    assert.ok((await look()).marked > 0, "the first change is hidden");
    assert.ok(Math.abs(start.distance / whole.distance - 1) < 0.01, "the whole model is not framed");
    assert.ok(apart(start, whole) > 0.1);
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.waitForTimeout(300);
    const kept = await camera();
    assert.ok(apart(kept, start) < 0.01 && Math.abs(kept.distance / start.distance - 1) < 0.01, "another mode moves the camera");
    await change().click();
    await p.waitForTimeout(300);
    assert.ok((await camera()).distance < start.distance / 3, "a click does not go to the change");
    await change().click();
    assert.equal(await change().count(), 0);
    // A file in another unit is a dot beside the old one, so the slider frames the revision that it shows.
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await open();
    await files(...[1, 0.01].map((unit, i) => ({ name: `unit-v${i + 1}.obj`, mimeType: "text/plain",
      buffer: Buffer.from("o plate\n" + block(0, [0, 0, 0], [80 * unit, 80 * unit, 4 * unit])) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    let tiny;
    for (const [side, size] of [["100", 1], ["0", 100], ["100", 1]]) {
      await p.locator(".revisions input").fill(side);
      await p.waitForTimeout(1000);
      const { distance } = await camera("wipe");
      tiny ??= distance;
      assert.ok(Math.abs(distance / tiny / size - 1) < 0.02, "the slider does not frame the revision at " + side);
      if (side === "0") assert.ok((await look()).marked > 0.05, "the old revision is not in view");
    }
    // Two small blocks at the ends of a long plate would be a few pixels on the whole of it. It opens near enough to
    // one of them to notice it, with some of the plate around, and the click goes closer. Also on a slow computer, where the search takes longer than the page may wait. There the clock runs a thousand times faster.
    const long = "o plate\n" + block(0, [0, 0, 0], [400, 60, 4]) + block(1, [0, 56, 4], [400, 4, 40]) + block(2, [0, 0, 4], [400, 4, 40]);
    const ends = block(3, [6, 40, 4], [2, 2, 2]) + block(4, [390, 40, 4], [2, 2, 2]);
    // Two thin strips nearer to each other would be too small to notice in one picture, so each has its own.
    const strips = block(3, [180, 40, 4], [6, 0.3, 0.3]) + block(4, [220, 40, 4], [6, 0.3, 0.3]);
    // Of a long thin strip, the click shows a piece.
    const strip = block(3, [150, 40, 4], [100, 0.2, 0.2]);
    for (const [added, speed, large] of [[strips, 1, 0.002], [strip, 1, 0.005], [ends, 1, 0.01], [ends, 1000, 0.01]]) {
      await p.getByLabel("Comparison mode").selectOption("wipe");
      await p.evaluate((speed) => {
        window.now ??= performance.now.bind(performance);
        performance.now = () => window.now() * speed;
      }, speed);
      await open();
      await files(...[long, long + added].map((text, i) =>
        ({ name: `long-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await p.waitForTimeout(1500);
      const opened = (await camera("wipe")).distance;
      const small = (await look()).marked;
      assert.ok(small > 0.0005 && small < 0.01, `too small or too large a change on opening, ${small} at ${speed}`);
      await change().click();
      await p.waitForTimeout(1500);
      const near = (await camera("wipe")).distance;
      assert.ok(near < opened * 0.95, "the click does not go closer " + speed);
      assert.ok((await look()).marked > large, "the changed place is not in view " + speed);
      await btn("Fit").click();
      assert.ok(near < (await camera("wipe")).distance / 20, "the click does not go to one place " + speed);
      const goes = p.locator(".change[aria-pressed=true] + .evidence .placements");
      if (added === strip) {
        assert.equal(await goes.count(), 0, "one place has no list of places");
        continue;
      }
      // The same control as for copies goes from one place to the next.
      assert.match(await goes.innerText(), /^Place\s+1\s+2$/);
      const at = [];
      for (const n of ["1", "2"]) {
        await goes.getByRole("button", { name: n, exact: true }).click();
        await p.waitForTimeout(1500);
        assert.equal(await goes.locator("[aria-pressed=true]").innerText(), n);
        assert.ok((await look()).marked > large, `place ${n} is not in view ${speed}`);
        const { target, distance } = await camera("wipe");
        at.push(target[0]);
        assert.ok(distance < near * 3, `place ${n} is far away`);
      }
      assert.ok(Math.abs(at[0] - at[1]) > 20, "both places are the same");
      assert.equal(await change().count(), 1, "going to a place clears the selection");
    }
    // A slot of 0.1 mm moved by 0.5 mm. Only a thin line of it is seen from outside, so the click shows a piece of it.
    const slot = (x) => "o plate\n" + block(0, [0, 0, 0], [60, 60, 2]) + block(1, [0, 0, 2], [x, 60, 1]) + block(2, [x + 0.1, 0, 2], [59.9 - x, 60, 1]);
    await open();
    await files(...[30, 30.5].map((x, i) => ({ name: `slot-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(slot(x)) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(1500);
    await change().click();
    await p.waitForTimeout(1500);
    const inSlot = (await look()).marked;
    assert.ok(inSlot > 0.003 && inSlot < 0.1, "the slot is not in color, or seen from inside the plate: " + inSlot);
    // From above, from below and from a side.
    const pane = await p.locator(".viewport canvas").boundingBox();
    for (const [dx, dy] of [[0, 200], [0, -260], [330, -200]]) {
      await change().click();
      await btn("Fit").click();
      const [x, y] = [pane.x + (pane.width - dx) / 2, pane.y + (pane.height - dy) / 2];
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + dx, y + dy, { steps: 5 });
      await p.mouse.up();
      await p.locator(".change").first().click();
      await p.waitForTimeout(1500);
      const { marked } = await look();
      assert.ok(marked > 0.001 && marked < 0.1, `the slot is not in color after a turn by ${dx}, ${dy}: ${marked}`);
    }
    // The outline grew, and a small block inside it is new. It has a number too.
    await open();
    await files(...[plate, "o plate\n" + block(0, [-1, -1, 0], [82, 82, 4]) + block(1, [55, 60, 4], [4, 4, 4])].map((text, i) =>
      ({ name: `outline-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(1500);
    const listed = p.locator(".change[aria-pressed=true] + .evidence .placements");
    assert.match(await listed.innerText(), /^Place\s+1\s+2$/);
    await listed.getByRole("button", { name: "2", exact: true }).click();
    await p.waitForTimeout(1500);
    assert.ok((await camera("wipe")).target.every((v, i) => Math.abs(v - [57, 62, 6][i]) < 1.5), "place 2 is not the small block");
    // Two large blocks at the corners fill the view already, so the first click goes to one of them, and the next one clears.
    await open();
    await files(...[plate, plate + block(1, [0, 0, 4], [20, 20, 20]) + block(2, [60, 60, 4], [20, 20, 20])].map((text, i) =>
      ({ name: `corners-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.waitForTimeout(1500);
    const corners = (await camera("wipe")).distance;
    await change().click();
    await p.waitForTimeout(1500);
    assert.equal(await p.locator(".placements [aria-pressed=true]").innerText(), "1");
    assert.ok((await camera("wipe")).distance < 0.7 * corners, "the first click does not go to a place");
    await change().click();
    assert.equal(await change().count(), 0);
    // Hide while the search goes on: the camera does not turn to the hidden part.
    await open();
    await files(...[[plate + rib, 2], [plate + rib + added, 3]].map(([text, n], i) => ({ name: `two-v${i + 1}.obj`, mimeType: "text/plain",
      buffer: Buffer.from(text + "o post\n" + block(n, [0, 100, 0], [20, 20, 20])) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await btn("Clear selection").click();
    const straight = await camera("wipe");
    await p.locator(".change").first().evaluate(async (row) => {
      row.click();
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
      [...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Hide").click();
    });
    await p.waitForTimeout(1500);
    assert.ok(apart(await camera("wipe"), straight) < 0.001, "the camera turns to a hidden part");
    await btn("Show all").click();
    await p.evaluate(() => { performance.now = window.now; });
    // A block that is gone from the same mesh is marked in the old file only, so that revision is shown. A new one in the new file.
    for (const [old, next, side] of [[plate + rib + added, plate + rib, "0"], [plate + rib, plate + rib + added, "100"]]) {
      await p.getByLabel("Comparison mode").selectOption("wipe");
      await open();
      await files(...[old, next].map((text, i) => ({ name: `gone-v${i + 1}.stl`, mimeType: "text/plain", buffer: Buffer.from(stl(text)) })));
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      await at(side);
      await p.waitForTimeout(500);
      await change().click();
      await p.waitForTimeout(500);
      assert.ok((await look()).marked > 0.01, "the change is not in color " + side);
      await btn("Clear selection").click();
      await at("100");
    }
    // The whole part moved: both revisions lie on each other, so Fit frames one part and the slider keeps it in place.
    const elsewhere = plate.replace(/^v (\S+)/gm, (_, x) => "v " + (+x + 900));
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await open();
    await files(...[plate, elsewhere].map((text, i) => ({ name: `moved-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(text) })));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await btn("Fit").click();
    await p.waitForTimeout(500);
    assert.ok((await camera("wipe")).distance < 1.5 * whole.distance, "Fit frames the place where the part was as well");
    const shown = [];
    for (const side of ["100", "0"]) {
      await p.locator(".revisions input").fill(side);
      await p.waitForTimeout(300);
      shown.push((await p.locator(".viewport canvas").screenshot()).toString("base64"));
    }
    const jumps = await p.evaluate(async (images) => {
      const [a, b] = await Promise.all(images.map(async (image) => {
        const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + image)).blob());
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
        context.drawImage(bitmap, 0, 0);
        return context.getImageData(0, 0, bitmap.width, bitmap.height).data;
      }));
      return a.filter((v, i) => Math.abs(v - b[i]) > 60).length / a.length;
    }, shown);
    assert.ok(jumps < 0.002, "the part jumps between Before and After: " + jumps);
    await p.locator(".evidence").getByText("The view lays both files on each other.", { exact: true }).waitFor();
    // The same for a model of several parts, where no row stands for the move.
    const threeParts = (x) => [[80, 80, 4], [20, 20, 20], [10, 30, 5]].map((size, n) => `o part${n}\n` + block(n, [x, 100 * n, 0], size)).join("");
    await open();
    await files(...[0, 900].map((x, i) => ({ name: `model-v${i + 1}.obj`, mimeType: "text/plain", buffer: Buffer.from(threeParts(x)) })));
    await compare().click();
    await p.getByText(/^Whole model moved 900 mm\..* The view lays both files on each other\.$/).waitFor();
    await picker().waitFor({ state: "hidden" });
    // The same rib as a part of its own is faded, so it is no reason to turn.
    await select(plate + "o rib\n" + rib, plate + added.replaceAll(/f .*/g, (f) => f.replaceAll(/\d+/g, (n) => n - 8)) +
      "o rib\n" + block(2, [0, 30, 4], [80, 4, 24]));
    assert.ok(apart(await camera(), whole) < 0.001, "turned for a faded part");
    // The block moved from behind the rib to the front. Overlay only sketches the old one, so it is no reason either.
    await select(plate + rib + added, plate + rib + block(2, [38, 20, 4], [4, 4, 4]));
    assert.ok(apart(await camera(), whole) < 0.001, "turned for the faint old shape");
    // Nothing shows a block inside a closed box, so the whole part does.
    const box = block(1, [35, 35, 4], [10, 10, 10]);
    await select(plate + box, plate + box + block(2, [36, 36, 5], [8, 8, 8]));
    assert.ok((await camera()).distance > whole.distance, "too close to a change that cannot be seen");
    // An added part deep inside an assembly keeps its color behind twenty faint parts.
    const shells = Array.from({ length: 20 }, (_, i) => `o shell${i}\n` + block(i, [i, i, i], [80 - 2 * i, 80 - 2 * i, 80 - 2 * i])).join("");
    await select(shells, shells + "o core\n" + block(20, [30, 30, 30], [20, 20, 20]));
    await p.getByLabel("Comparison mode").selectOption("wipe");
    await p.waitForTimeout(500);
    const middle = await p.locator(".viewport canvas").boundingBox();
    const { color: core } = await look([middle.width / 2, middle.height / 2].map(Math.round));
    assert.ok(core[1] > 1.5 * core[0], "the color of an added part is lost: " + core);
    // In Overlay a removed part is red, and as faint as the old revision while another part is selected.
    const leg = "o leg\n" + block(1, [160, 0, 0], [40, 40, 40]);
    await select(plate + leg, plate);
    await btn("Clear selection").click();
    await p.waitForTimeout(300);
    const { red } = await look();
    assert.ok(red, "a removed part is not red");
    await p.getByRole("tab", { name: "Parts", exact: true }).click();
    const part = (name) => p.locator(".tab-panel li button[aria-pressed]").filter({ hasText: name }).first();
    await part("plate").click();
    await btn("Fit").click();
    await p.waitForTimeout(300);
    const { color } = await look(red);
    assert.ok(Math.max(...color) < 60 && Math.max(...color) > 0, "a removed part is not faint: " + color);
    await p.locator(".viewport canvas").click({ position: { x: red[0], y: red[1] } });
    await p.waitForTimeout(300);
    assert.equal(await part("leg").getAttribute("aria-pressed"), "true", "a removed part cannot be clicked");
    await btn("Fit").click();
    await p.waitForTimeout(300);
    const again = (await look(red)).color;
    assert.ok(again[0] > 90 && again[0] > again[1] * 1.3, "a selected removed part is not red: " + again);
    console.log("a removed part is faint in Overlay while another part is selected");
    await btn("Jubilee").click();
    await change().filter({ hasText: "Hotend fan" }).waitFor();
    console.log("a selected change is not hidden behind its own part");
    // One box per part: some grow, some move and some are left out of the new revision.
    const boxes = (next, grow) => {
      const lines = [];
      for (let i = 0, v = 0; i < 60; i++) {
        if (next && i >= 45) continue;
        const [x, y, z] = [i * 40, next && i >= 30 ? i : 0, 0], size = [10 + i / 10, 12, next && grow && i < 30 ? (i === 20 ? 12 : 9) : 6];
        lines.push("o part_" + i);
        for (let k = 0; k < 8; k++)
          lines.push(`v ${x + size[0] * (k & 1)} ${y + size[1] * ((k >> 1) & 1)} ${z + size[2] * (k >> 2)}`);
        for (const face of [[1, 3, 4, 2], [5, 6, 8, 7], [1, 2, 6, 5], [3, 7, 8, 4], [1, 5, 7, 3], [2, 4, 8, 6]])
          lines.push("f " + face.map((n) => n + v).join(" "));
        v += 8;
      }
      return Buffer.from(lines.join("\n"));
    };
    const headings = p.locator(".section-heading");
    const inList = (locator) => locator.evaluateAll((all) => all.every((el) => {
      const row = el.getBoundingClientRect(), list = el.closest(".changes").getBoundingClientRect();
      return row.top >= list.top - 1 && row.bottom <= list.bottom + 1;
    }));
    for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]]) {
      await p.setViewportSize({ width, height });
      for (const grow of [true, false]) {
        await open();
        await files(...[false, true].map((next) => ({ name: next + ".obj", mimeType: "text/plain", buffer: boxes(next, grow) })));
        await compare().click();
        await picker().waitFor({ state: "hidden" });
        await headings.first().waitFor();
        assert.deepEqual((await headings.allTextContents()).map((text) => text.replace(/\d+/, " $&")),
          [...(grow ? ["Shape & properties 30"] : []), "Placement 15", "Parts & quantities 15"]);
        // It opens on the part that changed most. Without a reshaped part it shows the whole model and every group.
        assert.equal(await change().count(), grow ? 1 : 0);
        if (grow) assert.match(await change().innerText(), /part.20\b/i);
        assert.ok(await inList(grow ? change() : headings), "out of view " + width);
      }
    }
    const visitParts = async () => {
      await p.getByRole("tab", { name: "Parts", exact: true }).click();
      await p.getByRole("tab", { name: "Changes", exact: true }).click();
      await headings.first().waitFor();
    };
    // No group fits open on this phone. One tap on the first one opens it and shows its largest change.
    assert.equal(await p.locator(".change").count(), 0);
    await headings.first().getByRole("button").click();
    assert.equal(await p.locator(".change").count(), 15);
    assert.match(await change().innerText(), /part.44\b/i);
    assert.ok(await inList(change()), "the change is out of view");
    // With a group open, a heading opens its group and nothing else.
    await btn("Clear selection").click();
    await headings.nth(1).getByRole("button").click();
    assert.equal(await change().count(), 0);
    await headings.nth(1).getByRole("button").click();
    await visitParts();
    assert.equal(await p.locator(".change").count(), 15);
    await btn("Stealthburner").click();
    await change().waitFor();
    await btn("Clear selection").click();
    const opened = await p.locator(".change").count();
    assert.ok(opened > 0);
    await visitParts();
    assert.equal(await p.locator(".change").count(), opened);
    const hole = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url));
    await open();
    await files(hole("base"), hole("head"));
    await compare().click();
    await p.getByText("1 design change", { exact: true }).waitFor();
    await btn("Clear selection").click();
    await p.locator(".change").filter({ hasText: /2 reshaped/ }).click();
    await p.locator(".placements").getByRole("button", { name: "2", exact: true }).click();
    await change().filter({ hasText: "Reshaped" }).waitFor();
    assert.equal(await p.locator(".placements [aria-pressed=true]").textContent(), "2");
    console.log("one edit to a repeated part is one row");
    const bearings = (side) => fileURLToPath(new URL(`../../fixtures/controlled/c06_remove_bearing/${side}.step`, import.meta.url));
    await open();
    await files(bearings("base"), bearings("head"));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    const only = p.locator(".change"), copy = p.locator(".placements button");
    const decide = async (i, decision) => {
      await only.click();
      if (i) await copy.nth(i).click();
      await p.locator(".review-state select").selectOption(decision);
      await btn("Clear selection").click();
      return only.textContent();
    };
    await btn("Clear selection").click();
    assert.equal(await only.textContent(), "Rail bearing2 removed");
    await only.click();
    assert.deepEqual(await copy.allTextContents(), ["1", "2", "Quantity 8 → 6"]);
    await btn("Isolate").click();
    await copy.last().click();
    await at("0"); // the removed part stays in view
    await btn("Show all").click();
    await btn("Clear selection").click();
    assert.equal(await decide(1, "investigate"), "Rail bearing · Investigate2 removed");
    assert.equal(await decide(0, "accepted"), "Rail bearing · Investigate2 removed");
    assert.equal(await decide(1, ""), "Rail bearing · 1 of 2 accepted2 removed");
    assert.equal(await decide(1, "accepted"), "Rail bearing · Accepted2 removed");
    await p.getByText("1 design change · 1 reviewed", { exact: true }).waitFor();
    assert.deepEqual(await p.locator(".review-state option").allTextContents(), []);
    await only.click();
    assert.deepEqual((await p.locator(".review-state option").allTextContents()).map((text) => text.trim()), ["Not reviewed", "Accepted", "Investigate"]);
    await btn("Clear selection").click();
    // Counted by shape or by name, these bearings are the same line.
    await p.getByRole("tab", { name: "BOM", exact: true }).click();
    const tab = p.getByRole("tabpanel");
    assert.deepEqual(await tab.getByRole("heading").allTextContents(), ["Quantities", "Assemblies with a change"]);
    assert.equal(await tab.getByRole("table").count(), 1);
    assert.match(await tab.innerText(), /rail_bearing: removed/);
    await p.getByRole("tab", { name: "Changes", exact: true }).click();
    await btn("Voron Tap").click();
    await change().filter({ hasText: "Belt cover" }).waitFor();
    await p.locator(".review-state select").selectOption("accepted");
    await btn("Clear selection").click();
    await p.locator(".change").filter({ hasText: "Belt cover · AcceptedAdded" }).waitFor();
    await btn("Filter").click();
    await p.getByLabel("Review status").selectOption("pending");
    assert.equal(await p.locator(".change").filter({ hasText: "Accepted" }).count(), 0);
    await btn("Reset").click();
    console.log("removed copies, their quantity and every decision can be seen");
    // A link that names a change without a camera shows that change, in every mode. One with a camera keeps it.
    const isNear = async (link, id) => {
      await p.goto("about:blank");
      await p.goto(link);
      await change().waitFor();
      await p.waitForTimeout(1500);
      const { distance } = await camera(id);
      assert.equal(await change().count(), 1);
      await btn("Fit").click();
      return distance < (await camera(id)).distance * 0.95;
    };
    const jubilee = JSON.parse(await readFile(new URL("../public/samples/jubilee-groovemount/report.json", import.meta.url), "utf8"));
    const wedge = jubilee.changes.findIndex((c) => c.name.endsWith("wedge_plate")); // small, so that the view has to go closer
    for (const [mode, id] of [["wipe", "wipe"], ["overlay", "overlay"], ["split", "head"]])
      assert.ok(await isNear(root + `compare/?sample=jubilee-groovemount&view=${mode}&change=${wedge}`, id), "a link does not show its change: " + mode);
    await p.locator(".copy-view").click();
    const fitted = await p.evaluate(() => navigator.clipboard.readText());
    assert.match(fitted, new RegExp(`headCam=.*change=${wedge}(&|$)`));
    assert.equal(await isNear(fitted, "head"), false, "a link does not keep its camera");
    assert.ok(await isNear(root + "compare/?sample=gantry-review&view=wipe&change=8", "wipe"), "a link does not show its removed part");
    await at("0"); // where it is
    // A sample opens on the whole model, with all of its reshaped part in color. One click goes closer to what changed there.
    await p.goto(root + "compare/?sample=stealthburner-cw2");
    await change().waitFor();
    await p.waitForTimeout(1500);
    const { distance: sampleOpens } = await camera("wipe");
    assert.ok((await look()).marked > 0.005, "a sample opens without color");
    await change().click();
    await p.waitForTimeout(1000);
    assert.equal(await change().count(), 1, "the first click clears the selection of a sample");
    assert.ok((await camera("wipe")).distance < sampleOpens / 2, "the click does not go closer to the change of a sample");
    await btn("Fit").click();
    assert.ok(Math.abs((await camera("wipe")).distance / sampleOpens - 1) < 0.01, "a sample does not open on the whole model");
    await p.goto(root + "compare/?sample=voron-tap-r6-r8&view=wipe&change=79");
    await change().waitFor();
    assert.ok(await inList(change()));
    await p.locator("canvas").first().waitFor();
    console.log("long lists show every group and still open the one that a link points to");
    for (const [width, height] of [
      [320, 568],
      [390, 844],
      [834, 1112],
      [844, 390],
      [1280, 720],
    ]) {
      await p.setViewportSize({ width, height });
      await p.waitForTimeout(200);
      assert.equal(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        true,
        "page overflow " + width,
      );
      for (const label of ["Changes", "Parts", "Report"]) {
        await p.getByRole("tab", { name: label, exact: true }).click();
        assert.ok((await p.locator("[role=tabpanel]").boundingBox()).height > 60);
      }
      await open();
      const box = await picker().boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width);
      await btn("Close").click();
    }
    console.log("five viewport sizes passed");
    await p.goto(root + "compare/?files=1");
    const address = p.getByLabel(/public pull request/);
    const said = p.locator(".file-status");
    await p.route("https://api.github.com/**", () => {}); // never answers
    await address.fill("https://github.com/owner/robot/pull/6");
    await address.press("Enter");
    await p.getByText("Reading pull request…").waitFor();
    await btn("Cancel comparison").click();
    await change().waitFor();
    await open();
    assert.equal(await said.textContent(), "", "a cancelled request leaves an error");
    await p.unroute("https://api.github.com/**");
    await address.fill("owner/robot#6");
    await btn("Open pull request").click();
    await p.getByText("Use a github.com pull request URL.").waitFor();
    await address.fill("");
    assert.equal(await said.textContent(), "");
    await p.route("https://api.github.com/**", (route) => route.fulfill({ status: 404, json: {} }));
    await address.fill("https://github.com/owner/robot/pull/6/files");
    await btn("Open pull request").click();
    await p.getByText(/private or does not exist/).waitFor();
    await p.locator("input[type=file]").first().setInputFiles(base);
    await btn("Add the new revision").waitFor();
    assert.equal(await address.count(), 0);
    await btn("Remove old revision").click();
    const [target, fork, tip] = ["a", "c", "b"].map((x) => x.repeat(40));
    await p.route("https://api.github.com/repos/owner/robot/pulls/6", (route) =>
      route.fulfill({ json: { base: { sha: target }, head: { sha: tip } } }));
    await p.route(`https://api.github.com/repos/owner/robot/compare/${target}...${tip}?per_page=1`, (route) =>
      route.fulfill({ json: { merge_base_commit: { sha: fork }, files: [
        { status: "modified", filename: "cad/arm.urdf" }, { status: "modified", filename: "cad/table.step" }, { status: "added", filename: "cad/<b>new.step" },
      ] } }));
    for (const [sha, name] of [[fork, base], [tip, head]]) {
      const text = await readFile(name, "utf8");
      await p.route(`https://raw.githubusercontent.com/owner/robot/${sha}/cad/arm.urdf`, (route) =>
        route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: text }));
    }
    for (const [sha, side] of [[fork, "base"], [tip, "head"]]) {
      const step = await readFile(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url), "utf8");
      await p.route(`https://raw.githubusercontent.com/owner/robot/${sha}/cad/table.step`, (route) =>
        route.fulfill({ headers: { "access-control-allow-origin": "*" }, body: step }));
    }
    await address.press("Enter");
    await p.getByText("Showing 2 of 3 CAD files. Not shown: <b>new.step (added).").waitFor();
    await p.locator(".change").filter({ hasText: "mass" }).waitFor();
    assert.ok(p.url().includes("compare/?preview=1#repo=owner%2Frobot&pr=6&base=" + fork));
    assert.equal(await p.getByRole("link", { name: "PR #6" }).getAttribute("href"), "https://github.com/owner/robot/pull/6");
    await p.locator(".copy-view").click();
    const shared = await p.evaluate(() => navigator.clipboard.readText());
    for (const again of [() => p.reload(), () => p.goto("about:blank").then(() => p.goto(shared))]) {
      await again();
      await p.locator(".change").filter({ hasText: "mass" }).waitFor();
      await p.getByText("Showing 2 of 3 CAD files.", { exact: true }).waitFor();
    }
    await btn("table.step").click();
    await p.locator(".change").filter({ hasText: "plate" }).first().waitFor();
    const table = p.url();
    // The link of the comment opens on the first change. A link with a view or a change of its own keeps them.
    const opens = async (own, view) => {
      await p.goto("about:blank");
      await p.goto(table + own);
      await p.locator(".viewport canvas[data-engine]").first().waitFor();
      await p.waitForTimeout(1000);
      assert.equal(await mode.inputValue(), view, "the view of a preview " + own);
      const selected = await p.locator(".change").evaluateAll((rows) => rows.flatMap((row, i) => row.ariaPressed === "true" ? [i] : []));
      const { distance } = await camera(view === "split" ? "head" : view);
      await btn("Fit").click();
      return { selected, near: distance / (await camera(view === "split" ? "head" : view)).distance };
    };
    const comment = await opens("", "wipe");
    assert.deepEqual(comment.selected, [0]);
    assert.ok(comment.near < 1.001, "farther away than the whole model");
    assert.deepEqual((await opens("&view=split", "split")).selected, []);
    const last = await opens("&change=1", "wipe");
    assert.equal(last.selected.length, 1);
    assert.ok(last.near < 0.95, "a preview does not show the change of its link");
    for (const [run, count] of [["", 0], ["&run=5", 1]]) {
      await p.goto("about:blank");
      await p.goto(table + run);
      await p.locator(".change").filter({ hasText: "plate" }).first().waitFor();
      await p.getByRole("tab", { name: "Report", exact: true }).click();
      await p.getByText("owner/robot · cad/table.step").waitFor();
      assert.equal(await p.getByText("See the GitHub report for exact STEP checks.").count(), count);
      assert.equal(await p.getByRole("link", { name: "Full GitHub report" }).count(), count);
      assert.equal(await btn("Get this on every pull request").count(), 1 - count);
    }
    console.log("a public pull request opens by its link");
    const viewport = p.viewportSize();
    for (const width of [1280, 390]) {
      await p.setViewportSize({ width, height: 844 });
      await p.goto("about:blank");
      await p.goto(table);
      await change().filter({ hasText: "plate" }).waitFor();
      await mode.selectOption("split");
      await p.locator("canvas").first().press("ArrowRight");
      await p.locator("canvas").first().press("=");
      await p.waitForTimeout(500);
      // The copied link holds the file, the selection and both cameras.
      const state = async () => {
        await p.evaluate(() => navigator.clipboard.writeText(""));
        await p.locator(".copy-view").click();
        await p.waitForFunction(async () => await navigator.clipboard.readText());
        return p.evaluate(() => navigator.clipboard.readText());
      };
      const before = await state();
      assert.match(before, /index=1.*baseCam=.*headCam=.*change=/);
      const more = btn("Get this on every pull request"), open = table.replace("preview=1", "preview=1&setup=1");
      await more.press("Enter");
      await inSetup(open, true);
      await btn("Copy workflow").waitFor();
      await p.keyboard.press("Escape");
      await inSetup(table, false);
      assert.equal(await state(), before);
      await more.click();
      await inSetup(open, true);
      await p.reload();
      await inSetup(open, true);
      await btn("Close").click();
      await inSetup(table, false);
      await p.locator(".change").filter({ hasText: "plate" }).first().waitFor();
    }
    await p.setViewportSize(viewport);
    console.log("a preview leads to the setup and comes back unchanged");
    const body = await readFile(head, "utf8"), size = Buffer.byteLength(body);
    const cors = { "access-control-allow-origin": "*" };
    const stored = `https://raw.githubusercontent.com/owner/robot/${tip}/cad/arm.urdf`;
    const pointer = (route) => route.fulfill({
      headers: cors, body: `version https://git-lfs.github.com/spec/v1\noid sha256:${"0".repeat(64)}\nsize ${size}\n` });
    await p.route(stored, pointer);
    const media = `https://media.githubusercontent.com/media/owner/robot/${tip}/cad/arm.urdf`;
    await p.route(media, (route) => route.fulfill({ status: 404, headers: cors }));
    await btn("arm.urdf").click();
    await p.getByText("GitHub could not provide arm.urdf from Git LFS. Choose the files instead.").waitFor();
    assert.equal(await btn("Get this on every pull request").count(), 0, "\"this\" is an error here");
    await btn("Choose files").click();
    await picker().waitFor();
    await btn("Close").click();
    await p.unroute(media);
    await p.route(media, (route) => route.fulfill({ headers: cors, body }));
    await btn("Retry preview").click();
    await p.locator(".change").filter({ hasText: "mass" }).waitFor();
    assert.equal(await btn("Get this on every pull request").count(), 1);
    await p.unroute(stored, pointer);
    await p.unroute(media);
    console.log("a preview reads files in Git LFS");
    await p.goto(root + "compare/?preview=1#repo=none");
    await p.getByRole("status").getByRole("button", { name: "Compare files" }).click();
    await picker().waitFor();
    await p.goto(table.replace("index=1", "index=0"));
    await p.locator(".change").filter({ hasText: "mass" }).waitFor();
    const first = p.url();
    // The code comes before it is needed: the reader with the file window, the CAD kernel with a file that needs it,
    // and the 3D view after them. A preview gets the 3D view last, because the list of changes does not need it.
    const visit = async (url, prepare = () => {}) => {
      const page = await browser.newPage(), asked = [];
      page.setDefaultTimeout(18000);
      page.on("request", (r) => asked.push(r.url()));
      await prepare(page);
      await page.goto(url);
      await page.waitForTimeout(1000);
      const scripts = () => new Set(asked.filter((url) => /\/_next\/.*\.js$/.test(url)));
      return { page, scripts, reader: () => asked.some((url) => url.endsWith("/parse-worker.js")), kernels: () => asked.filter((url) => url.endsWith(".wasm")).length };
    };
    const compareIn = async (page) => {
      for (const [i, file] of [base, head].entries()) await page.locator("input[type=file]").nth(i).setInputFiles(file);
      await page.getByRole("button", { name: "Compare in this browser" }).click();
      await page.locator(".viewport canvas").waitFor();
    };
    const local = await visit(root + "compare/?files=1"), early = local.scripts();
    assert.deepEqual([local.reader(), local.kernels()], [true, 0]);
    await compareIn(local.page);
    assert.deepEqual([...local.scripts()], [...early], "the 3D code comes after the comparison");
    assert.equal(local.kernels(), 0);
    await local.page.getByRole("button", { name: /Compare files/ }).click();
    await local.page.locator("input[type=file]").first().setInputFiles({ name: "part.step", mimeType: "text/plain", buffer: Buffer.from("ISO-10303-21;") });
    await local.page.waitForTimeout(500);
    assert.equal(local.kernels(), 1, "the CAD kernel waits for the comparison");
    await local.page.close();
    const hang = () => {}, githubFiles = "https://raw.githubusercontent.com/**";
    const waiting = await visit(first, (page) => page.route(githubFiles, hang)), code = [...early].filter((url) => !waiting.scripts().has(url));
    assert.ok(code.length > 0, "the 3D code competes with the files of a preview");
    assert.deepEqual([waiting.reader(), waiting.kernels()], [true, 0]);
    await waiting.page.close();
    const step = await visit(first.replaceAll("arm.urdf", "table.step"), (page) => page.route(githubFiles, hang));
    assert.equal(step.kernels(), 1, "the CAD kernel waits for the files of a preview");
    await step.page.close();
    // A page with routes has no cache, like a private window. The comparison uses the kernel that is there.
    const once = await visit(first.replaceAll("arm.urdf", "table.step"), (page) => page.route(githubFiles, async (route) => route.fulfill({ headers: cors,
      body: await readFile(new URL(`../../fixtures/controlled/c05_add_hole/${route.request().url().includes(fork) ? "base" : "head"}.step`, import.meta.url)) })));
    await once.page.locator(".change").first().waitFor();
    assert.equal(once.kernels(), 1, "the CAD kernel is downloaded twice");
    await once.page.close();
    // A browser that cannot hand it over compares anyway. One without WebAssembly says that it cannot, and the page stays.
    const parts = ["base", "head"].map((side) => fileURLToPath(new URL(`../../fixtures/controlled/c05_add_hole/${side}.step`, import.meta.url)));
    const compareParts = async (script, files = parts, argument) => {
      const { page } = await visit(root + "compare/?files=1", (page) => page.addInitScript(script, argument));
      for (const [i, part] of files.entries()) await page.locator("input[type=file]").nth(i).setInputFiles(part);
      await page.getByRole("button", { name: "Compare in this browser" }).click();
      return page;
    };
    const own = await compareParts(() => {
      const { postMessage } = Worker.prototype;
      Worker.prototype.postMessage = function (data, ...more) {
        if (data.kernel) throw new DOMException("The module could not be cloned.", "DataCloneError");
        return postMessage.call(this, data, ...more);
      };
    });
    await own.locator(".change").first().waitFor();
    await own.close();
    const bare = await compareParts(() => {
      delete window.WebAssembly;
      window.Worker = class extends Worker {
        constructor(url) { super(URL.createObjectURL(new Blob([`delete self.WebAssembly; importScripts(${JSON.stringify(new URL(url, location.href).href)});`]))); }
      };
    });
    await bare.locator(".file-status").filter({ hasText: "Could not compare." }).waitFor();
    assert.equal(await bare.getByRole("button", { name: "Compare in this browser" }).isEnabled(), true);
    await bare.close();
    // Two large files have a reader each, where there is room for two. If the second one fails or is silent, the
    // first one reads both.
    const large = await Promise.all(parts.map(async (part, i) => ({ name: `part-${i}.step`, mimeType: "text/plain",
      buffer: Buffer.from((await readFile(part, "utf8")).replace("DATA;", "DATA;\n" + "/* padding, because small files have one reader */\n".repeat(15000))) })));
    const reading = (files, cores, ...sources) => compareParts(({ cores, sources }) => {
      Object.defineProperty(navigator, "hardwareConcurrency", { value: cores });
      Object.defineProperty(navigator, "deviceMemory", { value: 8 });
      window.readers = 0;
      window.stopped = new Set();
      window.Worker = class extends Worker {
        constructor(url) {
          const source = sources[window.readers++];
          super(source == null ? url : URL.createObjectURL(new Blob([source])));
        }
        terminate() { window.stopped.add(this); super.terminate(); }
      };
    }, files, { cores, sources });
    const readers = (page) => page.evaluate(() => [window.readers, window.stopped.size]);
    for (const [files, cores, count] of [[large, 8, 2], [large, 2, 1], [parts, 8, 1]]) {
      const page = await reading(files, cores), warnings = [];
      page.on("console", (message) => warnings.push(message.text()));
      await page.locator(".change").first().waitFor();
      assert.deepEqual([await readers(page), warnings.filter((text) => /second reader/.test(text))], [[count, count], []]);
      await page.close();
    }
    for (const second of ["throw new Error('no memory')", ""]) {
      const page = await reading(large, 8, undefined, second);
      await page.locator(".change").first().waitFor();
      assert.deepEqual(await readers(page), [2, 2]);
      await page.close();
    }
    const both = await reading(large, 8, "", "");
    await both.getByRole("button", { name: "Cancel comparison" }).click();
    await both.locator(".file-dialog").waitFor({ state: "hidden" });
    assert.deepEqual(await readers(both), [2, 2]);
    await both.close();
    console.log("two large files are read at the same time, with one reader left if the other fails");
    // What could not be loaded early is loaded when it is needed.
    const lost = await visit(root + "compare/?files=1", (page) => page.route((url) => code.includes(url.href) || url.href.includes("/vendor/"), (route) => route.abort()));
    await lost.page.unrouteAll();
    await compareIn(lost.page);
    await lost.page.close();
    const sample = await visit(root + "compare/");
    assert.equal(sample.reader(), false);
    await sample.page.close();
    console.log("the code for own files and previews is loaded early");
    await p.getByRole("link", { name: "Skip to review" }).press("Enter");
    await p.waitForFunction(() => document.activeElement?.id === "result");
    await p.waitForFunction((url) => location.href === url, first);
    await p.goto(first.replace("pr=6", "pr=7"));
    await p.getByRole("link", { name: "PR #7" }).waitFor();
    await p.goBack();
    await p.getByRole("link", { name: "PR #6" }).waitFor();
    // Two sizes of a pyramid. The saved decisions belong to the files and their units.
    const pyramid = (h) => ({ name: `pyramid-${h}.stl`, mimeType: "text/plain", buffer: Buffer.from("solid\n" +
      [["0 0 0", "0 9 0", "9 0 0"], ["0 0 0", "9 0 0", "0 0 " + h], ["0 0 0", "0 0 " + h, "0 9 0"], ["9 0 0", "0 9 0", "0 0 " + h]]
        .map((f) => "facet normal 0 0 0\nouter loop\n" + f.map((v) => `vertex ${v}\n`).join("") + "endloop\nendfacet\n").join("") +
      "endsolid\n") });
    // The Report tab says what the page does not say already, and only what concerns the open files.
    const panel = p.locator("#panel-about");
    const reported = async () => {
      await picker().waitFor({ state: "hidden" });
      await p.getByRole("tab", { name: "Report", exact: true }).click();
      return (await panel.innerText()).replace(/\s+/g, " ");
    };
    const missed = "Mirrored parts, small reshapes and parts flipped in place can be missed.";
    const contains = (text, yes, no) => {
      for (const words of yes) assert.ok(text.includes(words), words + " is missing: " + text);
      for (const words of no) assert.ok(!text.includes(words), words + " is still there: " + text);
    };
    await p.setViewportSize({ width: 1280, height: 800 });
    await p.goto(root + "compare/?files=1");
    await files(pyramid(5), pyramid(8));
    await compare().click();
    const small = await reported();
    contains(small, [missed, "Surface threshold 0.15 mm", "old mm", "STL, OBJ and BREP default", "Surface samples can miss small changes"],
      ["pyramid", "records", "Compared on this device", " ms", "sub-assembly", "STEP, IGES", "3MF", "URDF compares", "DXF", "Exact STEP"]);
    assert.ok(small.split(" ").length < 130, "the report has " + small.split(" ").length + " words");
    const saved = p.waitForEvent("download");
    await btn("Save Markdown ↓").click();
    const markdown = await readFile(await (await saved).path(), "utf8");
    assert.match(markdown, /pyramid-5\.stl → pyramid-8\.stl[^]*Read both files in [\d.]+ s and compared them in \d+ ms, in this browser\./);
    await open();
    await files(combined("base"), combined("head"));
    await compare().click();
    contains(await reported(), [missed, "a moved sub-assembly shows as each of its parts moving", "STEP, IGES", "Surface samples", "Exact STEP comparison limits"],
      ["records", "STL, OBJ and BREP default", "3MF", "URDF compares", "DXF"]);
    await open();
    await files(base, head);
    await compare().click();
    contains(await reported(), ["at zero joint angles", "URDF compares declared properties"], [missed, "Surface samples", "STEP", "DXF"]);
    await p.goto(root + "compare/?sample=voron-tap-r6-r8");
    await change().waitFor();
    contains(await reported(), ["Five matches need review", "exact STEP pipeline", "1 placement changed", "so it is not listed", "Exact STEP comparison limits", "licensed GPL-3.0"],
      ["Z probe carriage", "records", missed]);
    console.log("the Report tab does not repeat the page");
    for (const [width, old, next, unit] of [[1440, base, head], [390, pyramid(5), pyramid(8), "in"]]) {
      await p.setViewportSize({ width, height: 844 });
      await p.goto(root + "compare/");
      await change().waitFor();
      await open();
      await files(old, next);
      for (const side of unit ? ["Old units", "New units"] : []) await p.getByLabel(side).selectOption(unit);
      await compare().click();
      const row = unit ? p.locator(".change") : mass;
      const verdict = p.locator(".review-state select");
      const show = async () => {
        await picker().waitFor({ state: "hidden" });
        await row.waitFor();
        if (await row.getAttribute("aria-pressed") === "false") await row.click();
      };
      await show();
      await verdict.selectOption("investigate");
      await p.reload();
      await p.getByText("Your files are no longer open. Choose both revisions again.").waitFor();
      assert.equal(await p.locator("canvas").count(), 0);
      assert.equal(await p.locator(".report-title h2").textContent(), "Local files");
      await files(old, next);
      for (const side of unit ? ["Old units", "New units"] : []) assert.equal(await p.getByLabel(side).inputValue(), unit);
      await compare().click();
      await show();
      assert.equal(await verdict.inputValue(), "investigate");
    }
    console.log("a reload and another link never show the wrong model");
    // Two files of one part. There is nothing to list, to count or to hide around it.
    for (const [width, height] of [[1280, 800], [390, 844]]) {
      await p.setViewportSize({ width, height });
      await p.goto(root + "compare/?files=1");
      const pair = [pyramid(5), { ...pyramid(8), name: "my_mount-v2.stl" }];
      await files(...pair);
      await compare().click();
      await picker().waitFor({ state: "hidden" });
      const row = p.locator(".change");
      await row.filter({ hasText: "my_mount-v2.stl" }).waitFor();
      if (await row.getAttribute("aria-pressed") === "false") await row.click();
      await p.locator(".model-caption").filter({ hasText: "reshaped: my_mount-v2.stl" }).waitFor();
      const tabs = () => p.getByRole("tab").allTextContents();
      const absent = async (names) => { for (const name of names) assert.equal(await btn(name).count(), 0, name); };
      assert.deepEqual(await tabs(), ["Changes", "Report"]);
      await absent(["X-ray", "Hide", "Isolate"]);
      for (const name of ["Fit", "Clear selection", "Filter"]) assert.ok(await btn(name).isVisible());
      // A link that was copied from the Parts tab with this part hidden.
      await p.locator(".copy-view").click();
      const copied = await p.evaluate(() => navigator.clipboard.readText());
      for (const [tab, hide] of [["parts", "hide=0"], ["bom", "only="]]) {
        await p.goto("about:blank");
        await p.goto(copied.replace("tab=changes", "tab=" + tab + "&" + hide));
        await files(...pair);
        await compare().click();
        await picker().waitFor({ state: "hidden" });
        await row.waitFor();
        assert.equal(await p.getByRole("tab", { selected: true }).textContent(), "Changes");
        assert.equal(await p.getByText("All parts hidden").count(), 0);
        await absent(["Show all", "Undo"]);
      }
    }
    // The next comparison names a flagged part as the list did.
    await p.locator(".review-state select").selectOption("investigate");
    await open();
    await files({ ...pyramid(8), name: "my_mount-v2.stl" }, pyramid(11));
    await compare().click();
    await picker().waitFor({ state: "hidden" });
    await p.getByRole("tab", { name: "Report", exact: true }).click();
    await p.getByText("Flagged on the previous revision · my_mount-v2.stl.").waitFor();
    console.log("one part has no lists or tools for many");
    assert.deepEqual(errors, []);
    console.log("no browser errors and no request to an unknown site");

    // The graphics context goes away and comes back. The camera does not move.
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto(root + "compare/?sample=jubilee-groovemount&view=wipe&pos=100");
    await p.locator(".change").first().waitFor();
    const canvas = p.locator(".viewport canvas"), sentence = p.locator(".viewport [role=status]");
    await p.waitForTimeout(1000);
    assert.equal(await sentence.count(), 0);
    const context = (action) => canvas.first().evaluate((el, action) => {
      window.lostContext ??= el.getContext("webgl2").getExtension("WEBGL_lose_context");
      window.lostContext[action]();
    }, action);
    await context("loseContext");
    await sentence.filter({ hasText: "The 3D view has stopped." }).waitFor();
    await p.locator(".change").first().click();
    assert.equal(await change().count(), 1);
    await btn("Clear selection").click();
    // Overlay keeps this canvas, and side by side has others.
    await p.getByLabel("Comparison mode").selectOption("overlay");
    await p.waitForTimeout(200);
    assert.equal(await sentence.count(), 1);
    await p.getByLabel("Comparison mode").selectOption("split");
    await sentence.waitFor({ state: "detached" });
    // Another sample has a canvas of its own.
    await p.goto(root + "compare/?sample=jubilee-groovemount&view=wipe&pos=100&again");
    await p.locator(".change").first().waitFor();
    await p.waitForTimeout(1000);
    await context("loseContext");
    await sentence.waitFor();
    await btn("Stealthburner").click();
    await sentence.filter({ hasText: "stopped" }).waitFor({ state: "detached" });
    await p.waitForTimeout(1000);
    assert.equal(await sentence.count(), 0);
    // It is drawn again when the browser gives it back, also when one of two comes first.
    for (const mode of ["wipe", "split"]) {
      await p.goto(root + `compare/?sample=jubilee-groovemount&view=${mode}&pos=100&${mode}`);
      await p.locator(".change").first().waitFor();
      await p.waitForTimeout(1000);
      const views = await canvas.count(), before = [];
      for (let i = 0; i < views; i++) before.push(await canvas.nth(i).screenshot());
      const all = (action) => canvas.evaluateAll((list, action) => {
        window.contexts ??= list.map((el) => el.getContext("webgl2").getExtension("WEBGL_lose_context"));
        for (const one of window.contexts) one[action]();
      }, action);
      await all("loseContext");
      await sentence.waitFor();
      await all("restoreContext");
      await sentence.waitFor({ state: "detached" });
      await p.waitForTimeout(500);
      for (let i = 0; i < views; i++) assert.ok(before[i].equals(await canvas.nth(i).screenshot()), mode + " is not drawn again");
    }
    console.log("a lost 3D view says so and returns");

    // The real address, answered by the local build, with a stand-in for the script that Vercel serves.
    const site = "https://compair-cad.vercel.app/", rawFiles = "https://raw.githubusercontent.com/acme/secret-robot/";
    const script = `(() => {
      let edit, first = true;
      window.va = (type, value) => {
        if (type === "beforeSend") return (edit = value);
        const url = new URL(location.href);
        url.pathname = value.path;
        const event = edit({ type, url: url.href });
        const from = document.referrer, own = from.includes(location.host);
        if (event) fetch("/_vercel/insights/view", { method: "POST",
          body: JSON.stringify([event, value.route, ...(first && !own ? [from] : [])]) });
        first = false;
      };
      window.vaq.forEach((call) => window.va(...call));
    })()`;
    for (const blocked of [false, true]) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
      const sent = [], referrers = [];
      await context.route("**/*", async (route) => {
        const request = route.request(), url = request.url();
        if (url.startsWith(rawFiles)) return route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" } });
        if (!url.startsWith(site)) return url.startsWith("http") ? (errors.push(url), route.abort()) : route.continue();
        const path = url.slice(site.length);
        if (path === "_vercel/insights/script.js")
          return blocked ? route.abort("blockedbyclient") : route.fulfill({ contentType: "text/javascript", body: script });
        if (path === "_vercel/insights/view") {
          sent.push(JSON.parse(request.postData()));
          referrers.push((await request.allHeaders()).referer);
          return route.fulfill({ body: "OK" });
        }
        return route.fulfill({ response: await route.fetch({ url: root + path }) });
      });
      const p = await context.newPage();
      p.setDefaultTimeout(18000);
      p.on("pageerror", (e) => errors.push(e.message));
      const btn = (name) => p.getByRole("button", { name, exact: true });
      const views = [], from = "https://github.com/acme/secret-robot/pull/4821";
      const expect = async (name, ...first) => {
        views.push([{ type: "pageview", url: site + name }, "/" + name, ...first]);
        if (blocked) return;
        for (let i = 0; i < 100 && sent.length < views.length; i++) await p.waitForTimeout(50);
        assert.deepEqual(sent, views);
      };
      const choose = async (...names) => {
        for (const [i, name] of names.entries()) await p.locator("input[type=file]").nth(i).setInputFiles(
          name.startsWith("/") ? name : { name, mimeType: "text/plain", buffer: Buffer.from("# secret") });
      };
      await p.goto(site + "?repo=acme/secret-robot", { referer: from });
      await expect("", "https://github.com/");
      await btn("GitHub setup").click();
      await expect("setup");
      await btn("Close").click();
      await p.waitForURL(site + "?repo=acme/secret-robot");
      await p.goto(site + "?setup=1");
      await btn("Close").click();
      await p.waitForURL(site);
      await expect("setup", "");
      await p.goto(site + "compare/?sample=voron-tap-r6-r8&view=wipe&change=79&hide=3", { referer: from });
      await p.locator(".change[aria-pressed=true]").waitFor();
      for (const name of ["Parts", "Report", "Changes"]) await p.getByRole("tab", { name, exact: true }).click();
      await expect("compare/sample/voron-tap-r6-r8", "https://github.com/");
      await btn("Jubilee").click();
      await p.locator(".change[aria-pressed=true]").filter({ hasText: "Hotend fan" }).waitFor();
      await expect("compare/sample/jubilee-groovemount");
      await p.goto(site + "compare/?files=1#source=https://github.com/acme/secret-robot/pull/4821", { referer: from });
      await expect("compare/files", "https://github.com/");
      await choose("secret.sldprt");
      await p.getByText(/is unsupported/).waitFor();
      await choose("secret-old.obj", "secret-new.obj");
      await btn("Compare in this browser").click();
      await p.getByText(/Could not compare/).waitFor();
      await choose(base, head);
      await btn("Compare in this browser").click();
      await p.locator(".change").filter({ hasText: "mass" }).click();
      await expect("compare/own-files");
      const details = "#" + new URLSearchParams({
        repo: "acme/secret-robot", pr: "4821", run: "9911", base: "a".repeat(40), head: "b".repeat(40),
        old: "secret.stl", new: "secret.stl", unit: "mm", t: "0.15",
      });
      await p.goto(site + "compare/?preview=1&setup=1" + details, { referer: from });
      await btn("Close").click();
      await btn("Retry preview").waitFor();
      await expect("setup", "https://github.com/");
      await p.goto("about:blank");
      await p.goto(site + "compare/?preview=1" + details, { referer: from });
      await btn("Retry preview").click();
      await btn("Retry preview").waitFor();
      await expect("compare/pull-request", "https://github.com/");
      await p.waitForTimeout(300);
      assert.equal(sent.length, blocked ? 0 : views.length);
      assert.ok(referrers.every((address) => address === site), "the address is in a header");
      assert.deepEqual(await context.cookies(), []);
      assert.deepEqual(await p.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]), []);
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log("page views hold only page names, and the site works without the script");
  } finally {
    await browser.close();
  }
  await touchFiles();
  await previewNames();
  await endlessBrep();
  await refusedWebGL();
  await withoutWebGL();
  await drawings();
  await memoryBudget();
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
// The CAD kernel takes 2 GB for a sphere with a radius of 10 m, in a file of 2 KB. Each comparison has a budget for its
// memory: it is refused before it starts, or the reader is stopped, and the page stays as it was.
async function memoryBudget() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: ["--no-sandbox"] });
  const root = (process.env.BASE || "http://127.0.0.1:3000/").replace(/\/?$/, "/");
  const sphere = ["ISO-10303-21;", "HEADER;", "FILE_DESCRIPTION((''),'2;1');", "FILE_NAME('','',(''),(''),'','','');", "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));", "ENDSEC;", "DATA;",
    "#1=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#2);", "#2=APPLICATION_CONTEXT('core data for automotive mechanical design processes');",
    "#3=SHAPE_DEFINITION_REPRESENTATION(#4,#10);", "#4=PRODUCT_DEFINITION_SHAPE('','',#5);", "#5=PRODUCT_DEFINITION('design','',#6,#9);", "#6=PRODUCT_DEFINITION_FORMATION('','',#7);",
    "#7=PRODUCT('ball','ball','',(#8));", "#8=PRODUCT_CONTEXT('',#2,'mechanical');", "#9=PRODUCT_DEFINITION_CONTEXT('part definition',#2,'design');",
    "#10=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#11,#15),#27);", "#11=AXIS2_PLACEMENT_3D('',#12,#13,#14);", "#12=CARTESIAN_POINT('',(0.,0.,0.));", "#13=DIRECTION('',(0.,0.,1.));", "#14=DIRECTION('',(1.,0.,-0.));",
    "#15=MANIFOLD_SOLID_BREP('',#16);", "#16=CLOSED_SHELL('',(#17));", "#17=ADVANCED_FACE('',(#18),#22,.T.);", "#18=FACE_BOUND('',#19,.T.);", "#19=VERTEX_LOOP('',#20);", "#20=VERTEX_POINT('',#21);",
    "#21=CARTESIAN_POINT('',(6.123233995737E-13,-1.499759782662E-28,-1.E+04));", "#22=SPHERICAL_SURFACE('',#23,1.E+04);", "#23=AXIS2_PLACEMENT_3D('',#24,#25,#26);", "#24=CARTESIAN_POINT('',(0.,0.,0.));",
    "#25=DIRECTION('',(0.,0.,1.));", "#26=DIRECTION('',(1.,0.,0.));",
    "#27=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#31)) GLOBAL_UNIT_ASSIGNED_CONTEXT((#28,#29,#30)) REPRESENTATION_CONTEXT('Context #1','3D Context with UNIT and UNCERTAINTY'));",
    "#28=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));", "#29=(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.));", "#30=(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT());",
    "#31=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-07),#28,'distance_accuracy_value','confusion accuracy');", "#32=PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(#7));", "ENDSEC;", "END-ISO-10303-21;", ""].join("\n");
  const file = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const plates = ["base", "head"].map((side) => fileURLToPath(new URL(`../../fixtures/controlled/c16_hole_shift/${side}.step`, import.meta.url)));
  // Only the count of the faces matters before the start: 7,000 of them need about 1 GB. These belong to no solid, and
  // the sphere is small, so the file itself is read in a moment.
  const faces = sphere.replaceAll("1.E+04", "1.E+01").replace("#17=", Array.from({ length: 6999 }, (_, i) => `#${1000 + i}=ADVANCED_FACE('',(#18),#22,.T.);`).join("\n") + "\n#17=");
  // What the browser tells about the device is set here. The page counts its readers and the ones that it ended.
  const open = async (device, options = {}) => {
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 }, ...options });
    p.setDefaultTimeout(18000);
    p.crashed = false;
    p.on("crash", () => (p.crashed = true));
    await p.addInitScript(({ memory, cores = 2, vendor }) => {
      Object.defineProperty(Navigator.prototype, "deviceMemory", { get: () => memory });
      Object.defineProperty(Navigator.prototype, "hardwareConcurrency", { get: () => cores });
      if (vendor) Object.defineProperty(Navigator.prototype, "vendor", { get: () => vendor });
      window.readers = 0;
      window.stopped = 0;
      window.Worker = class extends Worker {
        constructor(url) { super(url); window.readers++; }
        terminate() { window.stopped++; super.terminate(); }
      };
    }, device);
    await p.goto(root + "compare/?files=1");
    return p;
  };
  const compare = async (p, old, now) => {
    for (const [i, part] of [old, now].entries()) await p.locator("input[type=file]").nth(i).setInputFiles(part);
    await p.getByRole("button", { name: "Compare in this browser" }).click();
  };
  const said = (p, text, timeout) => p.locator(".file-status").filter({ hasText: text }).waitFor({ timeout });
  const readers = (p) => p.evaluate(() => [window.readers, window.stopped]);
  const stays = async (p, names) => {
    assert.equal(await p.locator(".file-dialog").isVisible(), true);
    for (const name of names) assert.equal(await p.locator(".slots").getByText(name).count(), 1, name);
    assert.equal(await p.getByRole("button", { name: "Compare in this browser" }).isEnabled(), true);
    assert.equal(p.crashed, false);
  };
  const stop = "Could not compare. Stopped: reading the old file took more than 195 MB of memory, far more than a file with 1 face should need. A shape in it may be very large for its unit. Check the unit in your CAD program and export the file again, or try the GitHub Action.";
  try {
    // While it reads: the sphere is stopped at its budget, and the next comparison works.
    const p = await open({ memory: 8 });
    await compare(p, file("old.step", sphere), file("new.step", sphere));
    await said(p, stop, 5000);
    await stays(p, ["old.step", "new.step"]);
    assert.deepEqual(await readers(p), [1, 1]);
    await compare(p, ...plates);
    await p.locator(".change").first().waitFor();
    assert.equal(p.crashed, false);
    await p.close();
    // Two readers: the one that passes its budget ends both.
    const padded = sphere.replace("DATA;", "DATA;\n" + "/* padding, because small files have one reader */\n".repeat(12000));
    const two = await open({ memory: 8, cores: 8 });
    await compare(two, file("old.step", padded), file("new.step", padded));
    await said(two, /^Could not compare\. Stopped: reading the (old|new) file took more than 19\d MB of memory, far more than a file with 1 face should need\./, 5000);
    await stays(two, ["old.step", "new.step"]);
    assert.deepEqual(await readers(two), [2, 2]);
    await two.close();
    // Before the start: a device that reports little memory still compares small parts, and starts nothing for large ones.
    const little = await open({ memory: 0.25 });
    await compare(little, ...plates);
    await little.locator(".change").first().waitFor();
    await little.getByRole("button", { name: /Compare files/ }).click();
    await little.evaluate(() => (window.readers = window.stopped = 0));
    await compare(little, file("large-old.step", faces), file("large-new.step", faces));
    await said(little, "Could not compare. These files need about 1 GB of memory to compare, and a comparison on this device may use 450 MB. Nothing was started. Export the changed subassembly from both revisions, or try the GitHub Action.", 2000);
    await stays(little, ["large-old.step", "large-new.step"]);
    assert.deepEqual(await readers(little), [0, 0]);
    await little.close();
    // A phone or tablet gets less than a computer, also when its browser does not report memory. A narrow window is no phone.
    for (const [options, vendor, refused] of [
      [{ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "", true],
      [{ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "Apple Computer, Inc.", true],
      [{ viewport: { width: 390, height: 844 } }, "", false],
      [{}, "Apple Computer, Inc.", false],
    ]) {
      const q = await open({ vendor }, options);
      await compare(q, file("large-old.step", faces), file("large-new.step", faces));
      if (refused) await said(q, vendor ? /^Could not compare\. These files need about [2-9](\.\d)? GB of memory to compare, and a comparison on this device may use 800 MB\. Nothing was started\. .*, or use a computer\.$/
        : /^Could not compare\. These files need about 1 GB of memory to compare, and a comparison on this device may use 800 MB\. Nothing was started\. .*, or use a computer\.$/);
      else await q.locator(".file-dialog").waitFor({ state: "hidden" });
      assert.equal((await readers(q))[0], refused ? 0 : 1);
      await q.close();
    }
    console.log("a comparison keeps to its memory budget, and the page says why it did not start or was stopped");
  } finally {
    await browser.close();
  }
}
