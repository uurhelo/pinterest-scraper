const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { Library, parse, inspect } = require("./library");
const { extractPinsFromJson } = require("./collector");
const sharp = require("sharp");
test("Normalizes profiles, boards and sections", () => {
  assert.equal(
    parse("pinterest.com/demo/boards/").url,
    "https://www.pinterest.com/demo/",
  );
  assert.deepEqual(
    parse("https://www.pinterest.com/demo/art/section/blue%20sky/?x=1").parts,
    ["demo", "art", "section", "blue sky"],
  );
  for (const s of [
    "example.com/a/b",
    "pinterest.com/pin/1",
    "pinterest.com/a/%2F",
    "pinterest.com/a/CON",
    "pinterest.com/a/..%20",
  ])
    assert.throws(() => parse(s));
});
test("Feed prioritizes originals and excludes promoted pins", () => {
  const images = { orig: { url: "a" }, "736x": { url: "b" } };
  assert.deepEqual(
    extractPinsFromJson({
      resource_response: {
        data: [
          { id: 1, images },
          { id: 2, images, is_promoted: true },
        ],
        bookmark: "-end-",
      },
    }),
    { pins: [{ id: "1", url: "a" }], bookmark: "-end-" },
  );
});
test("Rejects error pages", async () =>
  assert.rejects(inspect(Buffer.from("<html>Oops</html>"))));
test("Indexes old images, repairs corrupt files, resumes, detects deletions and reuses exact copies", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-test-"));
  const lib = new Library(dir);
  t.after(() => {
    lib.close();
    fs.rmSync(dir, { recursive: true });
  });
  const data = await sharp({
    create: { width: 3, height: 3, channels: 3, background: "red" },
  })
    .png()
    .toBuffer();
  const file = path.join(dir, "pin_1.png");
  fs.writeFileSync(file, data);
  fs.writeFileSync(path.join(dir, "state.json"), '{"done":["1","2"]}');
  fs.writeFileSync(path.join(dir, "metadata.json"), "invalid");
  const index = () =>
    lib.index(
      dir,
      () => {},
      async () => {},
    );
  assert.deepEqual([...(await index())], ["1"]);
  const signal = new AbortController().signal;
  const save = (id) => lib.save(dir, id, "fixture", signal, async () => data);
  assert.equal((await save("2")).reused, true);
  fs.unlinkSync(file);
  assert.deepEqual([...(await index())], ["2"]);
  await save("1");
  fs.unlinkSync(file);
  fs.writeFileSync(file, "oops");
  assert.deepEqual([...(await index())], ["2"]);
  await save("1");
  assert.deepEqual(fs.readFileSync(file), data);
  assert.ok(fs.readdirSync(dir).some((x) => x.endsWith(".bak")));
  await assert.rejects(save("../../evil"));
  await assert.rejects(
    lib.save(dir, "3", "fixture", AbortSignal.abort(), async () => data),
  );
  assert.ok(!fs.readdirSync(dir).some((x) => x.endsWith(".part")));
});
