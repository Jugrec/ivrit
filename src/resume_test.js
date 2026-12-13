// Run against a served build: node src/resume_test.js http://localhost:8766/
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const course = require("../content/m4.json");
const vocab = require("../content/vocab.json");

const url = process.argv[2] || "http://localhost:8766/";
const start = new Date("2030-01-21T12:00:00Z");
const oneDay = 86400000;
const storageKey = "ivrit-state";
const firstLesson = course.lessons[0];
const due = { s: 1, d: 5, reps: 2, lapses: 0, last: +start - 4 * oneDay, due: +start - oneDay };
const cards = Object.fromEntries([
  ...course.words.map(({ id }) => ["w:" + id, due]),
  ...vocab.topics.flatMap(({ words }) => words).slice(0, 260).map(({ id }) => ["v:" + id, due])
]);
const initialState = {
  placement: { status: "done", result: { start: 4 } },
  settings: { sfx: false },
  cards,
  day: { d: "2030-01-21", ms: 0, plan: { t: +start, steps: [
    { k: "rev", t: "Повторение", m: 6 },
    { k: "voc", t: "Слова дня", m: 6 },
    { k: "les", id: firstLesson.id, t: "Урок 4.1", d: firstLesson.title, m: 12 }
  ] } }
};

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.IVRIT_TEST_CHROMIUM });
  try {
    const context = await browser.newContext({ timezoneId: "UTC", reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
    await page.addInitScript(({ key, state }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(state));
    }, { key: storageKey, state: initialState });

    const saved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), storageKey);
    const primary = page.locator("#todayActions button").first();
    const waitFor = id => page.locator("#" + id).waitFor({ state: "visible" });
    const question = async () => ({
      prompt: await page.locator("#qprompt").textContent(),
      word: await page.locator("#qword").textContent(),
      options: (await page.locator("#qopts button").allTextContents()).sort()
    });
    const reopen = async days => {
      await page.clock.setFixedTime(new Date(+start + days * oneDay));
      await page.goto(url);
      await waitFor("v-home");
      await primary.waitFor({ state: "visible" });
    };

    await reopen(0);
    assert.match(await primary.innerText(), /Начать: урок 4\.1/);
    assert.deepEqual((await saved()).day.plan.steps.map(step => step.k), ["les"]);
    assert.equal(await page.locator("#tDue").innerText(), "8");
    await primary.click();
    await waitFor("v-lesson");
    await page.locator("#lsNext").click();
    await page.locator("#wdNext").click();
    await page.locator("#wdNext").click();
    const secondWord = await page.locator("#wdHe").textContent();
    assert.match(await page.locator("#wdCount").innerText(), /Слово 2 /);

    await reopen(2);
    assert.match(await primary.innerText(), /Продолжить: урок 4\.1/);
    await page.getByRole("button", { name: "Повторить карточки (8)", exact: true }).click();
    assert.equal(await page.locator("#qcount").innerText(), "1 / 8");
    await page.locator("#b-quit").click();
    await page.locator("#vocActions").getByRole("button", { name: "Учить слова (10)" }).click();
    assert.equal(await page.locator("#vcCount").innerText(), "1 / 10");
    await page.locator("#vcQuit").click();
    await primary.click();
    await waitFor("v-words");
    assert.equal(await page.locator("#wdHe").textContent(), secondWord);
    assert.match(await page.locator("#wdCount").innerText(), /Слово 2 /);
    console.log("OK: a missed day, old daily plan, and optional batches of 8 and 10");

    for (let i = 1; i < firstLesson.words.length; i++) {
      await page.locator("#wdNext").click();
      await page.locator("#wdNext").click();
    }
    await waitFor("v-run");
    await page.locator("#b-skip").click();
    await page.locator("#b-check").click();
    const secondExercise = await question();
    const questionCount = await page.locator("#qcount").innerText();
    await reopen(5);
    await primary.click();
    await waitFor("v-run");
    assert.equal(await page.locator("#qcount").innerText(), questionCount);
    assert.deepEqual(await question(), secondExercise);
    console.log("OK: the same exercise and queue after two missed days");

    // Load the exercise snapshot format stored by older versions of the app.
    const state = await saved();
    state.resume = {
      id: firstLesson.id, hard: false, pos: 0, at: +start,
      queue: [{ ex: firstLesson.exercises[0] }], results: [], requeued: []
    };
    await page.evaluate(({ key, state }) => localStorage.setItem(key, JSON.stringify(state)), { key: storageKey, state });
    await reopen(5);
    await primary.click();
    await waitFor("v-run");
    await page.locator("#qopts button").filter({ hasText: firstLesson.exercises[0].options[0] }).click();
    await page.locator("#b-check").click();
    await reopen(7);
    await primary.click();
    await waitFor("v-summary");
    assert.equal((await saved()).resume, null);
    await reopen(9);
    assert.equal(await primary.innerText(), "Свои фразы по уроку");
    await primary.click();
    await waitFor("v-write");
    await page.locator("#wrIn").fill("הַדִּירָה חֲדָשָׁה");
    await page.locator("#wrCheck").click();
    assert.ok((await saved()).wr["out:" + firstLesson.id]);

    await reopen(11);
    assert.match(await primary.innerText(), /Начать: урок 4\.2/);
    await primary.click();
    await waitFor("v-lesson");
    assert.equal(Object.keys((await saved()).cards).filter(id => id.startsWith("v:")).length, 260);
    console.log("OK: a saved final answer leads to the result, own sentences, and the next lesson without clearing cards");

    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await reopen(13);
    assert.match(await primary.innerText(), /Продолжить: урок 4\.2/);
    await primary.click();
    await waitFor("v-lesson");
    assert.deepEqual(errors, []);
    console.log("OK: the installed offline assets preserve lesson continuation");
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
