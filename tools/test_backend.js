// backend/Code.gs를 Apps Script 없이 Node에서 점검한다. Gemini 응답은 가짜로 넣는다.
// 실행: node tools/test_backend.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const root = path.join(__dirname, "..");
const code = fs.readFileSync(path.join(root, "backend", "Foods.gs"), "utf8") + "\n" +
             fs.readFileSync(path.join(root, "backend", "Code.gs"), "utf8");

function makeSheet(name) {
  const rows = [];
  return {
    name, rows,
    getName: () => name,
    getLastRow: () => rows.length,
    getLastColumn: () => (rows[0] ? rows[0].length : 0),
    getRange: (r, c, nr, nc) => ({
      setValues: (vals) => {
        vals.forEach((v, i) => {
          const row = rows[r - 1 + i] || (rows[r - 1 + i] = []);
          v.forEach((x, j) => { row[c - 1 + j] = x; });
        });
        return { setFontWeight() {} };
      },
      getValues: () => rows.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc)),
      setValue: () => {},
    }),
    appendRow: (row) => rows.push(row),
    setFrozenRows() {},
    getDataRange: () => ({ getValues: () => rows.map((r) => r.slice()) }),
  };
}

function makeEnv({ key = "test-key", claudeKey = "", gemini }) {
  const sheets = {};
  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => (sheets[n] = makeSheet(n)),
    getSheets: () => Object.values(sheets),
    deleteSheet: (s) => delete sheets[s.name],
  };
  const props = { GEMINI_API_KEY: key };
  if (claudeKey) props.ANTHROPIC_API_KEY = claudeKey;
  const priv = { emails: makeSheet("emails") };
  const privSs = { getSheets: () => [{ setName: () => priv.emails }], getId: () => "PRIV", getSheetByName: (n) => priv[n] };
  const cache = {};
  const calls = [];
  const ctx = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, openByUrl: () => ss, create: () => privSs, openById: (id) => (id === "PRIV" ? privSs : null) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => (props[k] = v) }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => (cache[k] = v) }) },
    Utilities: { formatDate: () => "2026120214" },
    ContentService: {
      MimeType: { JSON: "json", JAVASCRIPT: "js" },
      createTextOutput: (s) => ({ text: s, setMimeType() { return this; } }),
    },
    UrlFetchApp: {
      fetch: (url, opt) => {
        calls.push({ url, opt, body: JSON.parse(opt.payload) });
        const r = gemini(JSON.parse(opt.payload), calls.length, url);
        return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.body) };
      },
    },
    Logger: { log: console.log },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return { ctx, sheets, calls, priv, props };
}

const post = (ctx, body) => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(body) } }).text);
const geminiText = (obj) => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] } });

// 1) setupSheets: 탭 생성, foods 채움
{
  const { ctx, sheets } = makeEnv({ gemini: () => geminiText({}) });
  ctx.setupSheets();
  for (const t of ["visitors", "tab_final", "users", "meals", "symptoms", "events", "foods"]) assert(sheets[t], t + " 탭 없음");
  assert.strictEqual(sheets.foods.rows.length, 1 + ctx.FOODS.length);
  console.log("ok setupSheets", ctx.FOODS.length, "foods");
}

// 2) analyze: 모델이 고른 이름 + 중량으로 DB 값 계산, 사진은 저장하지 않음
{
  const { ctx, sheets, calls } = makeEnv({
    gemini: () => geminiText({
      is_food: true,
      items: [
        { name: "쌀밥", label: "흰쌀밥", grams: 200, eaten: 1, confidence: 0.9 },
        { name: "고등어구이", label: "고등어 구이", grams: 120, eaten: 0.5, confidence: 0.8 },
        { name: "기타", label: "정체 모를 소스", grams: 30, eaten: 1 },
      ],
    }),
  });
  ctx.setupSheets();
  const res = post(ctx, { action: "analyze", id: "ABC123", image: "aGVsbG8=", mime: "image/jpeg" });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const rice = ctx.FOODS.find((f) => f.name === "쌀밥");
  const mack = ctx.FOODS.find((f) => f.name === "고등어구이");
  assert.strictEqual(res.items[0].protein, Math.round(rice.prot * 200 / 100 * 10) / 10);
  assert.strictEqual(res.items[1].protein, Math.round(mack.prot * 120 * 0.5 / 100 * 10) / 10);
  assert.strictEqual(res.items[2].protein, 0);
  const sent = calls[0].body;
  assert(sent.contents[0].parts[0].inline_data, "사진이 요청에 없음");
  assert.strictEqual(sent.generationConfig.responseMimeType, "application/json");
  assert(sent.generationConfig.responseSchema.properties.items.items.properties.name.enum.includes("기타"));
  assert.strictEqual(calls[0].opt.headers["x-goog-api-key"], "test-key");
  const stored = JSON.stringify(Object.values(sheets).map((s) => s.rows));
  assert(!stored.includes("aGVsbG8="), "사진이 시트에 저장됨");
  console.log("ok analyze", res.items.map((i) => `${i.name}:${i.protein}g`).join(", "), "합계", res.protein_g);
}

// 3) 구조화 출력이 400이면 JSON 형식만으로 다시 시도
{
  const { ctx, calls } = makeEnv({
    gemini: (p, n) => (n === 1 ? { code: 400, body: { error: { message: "schema" } } }
      : geminiText({ is_food: true, items: [{ name: "삶은 달걀", label: "삶은 계란", grams: 100, eaten: 1 }] })),
  });
  const res = post(ctx, { action: "analyze", id: "X", image: "aaaa" });
  assert.strictEqual(res.ok, true);
  assert.strictEqual(calls.length, 2);
  assert(!calls[1].body.generationConfig.responseSchema);
  console.log("ok schema fallback", res.items[0].protein, "g");
}

// 4) 키 없음 / 이상한 값 / 횟수 제한
{
  const { ctx } = makeEnv({ key: "", gemini: () => geminiText({}) });
  assert.strictEqual(post(ctx, { action: "analyze", image: "a" }).error, "no_key");
  const e2 = makeEnv({ gemini: () => geminiText({ is_food: true, items: [{ name: "우유", label: "우유", grams: 99999, eaten: 7 }] }) });
  const r2 = post(e2.ctx, { action: "analyze", id: "Y", image: "a" });
  assert.strictEqual(r2.items[0].grams, 2000);
  assert.strictEqual(r2.items[0].eaten, 1);
  for (let i = 0; i < 29; i++) post(e2.ctx, { action: "analyze", id: "Y", image: "a" });
  assert.strictEqual(post(e2.ctx, { action: "analyze", id: "Y", image: "a" }).error, "rate_limited");
  console.log("ok no_key / clamp / rate limit");
}

// 5) insert: 허용 탭만, server_time 자동, 수식 주입 막기
{
  const { ctx, sheets } = makeEnv({ gemini: () => geminiText({}) });
  ctx.setupSheets();
  assert.strictEqual(post(ctx, { action: "insert", table: "events", data: { id: "A", event: "visit", utm: "=HYPERLINK(1)" } }).ok, true);
  const row = sheets.events.rows[1];
  assert.strictEqual(Object.prototype.toString.call(row[1]), "[object Date]");
  assert.strictEqual(row[2], "'=HYPERLINK(1)");
  assert.strictEqual(post(ctx, { action: "insert", table: "foods", data: {} }).error, "table_not_allowed");
  assert.strictEqual(post(ctx, { action: "insert", table: "meals", data: { id: "A", items: [{ n: 1 }], protein_g: 30 } }).ok, true);
  assert.strictEqual(sheets.meals.rows[1][3], '[{"n":1}]');
  console.log("ok insert");
}

// 6) 수업 방식 doGet insert와 ping
{
  const { ctx, sheets } = makeEnv({ gemini: () => geminiText({}) });
  ctx.setupSheets();
  const out = ctx.doGet({ parameter: { action: "insert", table: "tab_final", data: JSON.stringify({ id: "A", email: "a@b.co", advice: "" }) }, parameters: {} });
  assert(out.text.includes('"success":true'));
  assert.strictEqual(sheets.tab_final.rows.length, 2);
  const ping = JSON.parse(ctx.doGet({ parameter: { action: "ping" }, parameters: {} }).text);
  assert.strictEqual(ping.ok, true);
  assert.strictEqual(ping.model, "gemini-3.8-flash");
  console.log("ok doGet insert / ping");
}

// 7) phrase
{
  const { ctx } = makeEnv({ gemini: () => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: "그릭요거트부터 조금씩 드셔 보세요." }] } }] } }) });
  const r = post(ctx, { action: "phrase", id: "A", symptom: "메스꺼움", remaining: 38, items: [{ name: "그릭요거트", amount: "150g", protein: 13 }] });
  assert.strictEqual(r.ok, true);
  console.log("ok phrase:", r.text);
}

// 8) 이메일: 공개 시트에는 가린 주소, 원본은 비공개 시트에만
{
  const { ctx, sheets, priv, props } = makeEnv({ gemini: () => geminiText({}) });
  ctx.setupSheets();
  assert.strictEqual(props.PRIVATE_SHEET_ID, "PRIV");
  post(ctx, { action: "insert", table: "tab_final", data: { id: "A", email: "hello@naver.com", advice: "x" } });
  ctx.doGet({ parameter: { action: "insert", table: "tab_final", data: JSON.stringify({ id: "B", email: "ab@gmail.com", advice: "" }) }, parameters: {} });
  const pub = JSON.stringify(sheets.tab_final.rows);
  assert(pub.includes("he****@naver.com") && pub.includes("ab****@gmail.com"), pub);
  assert(!pub.includes("hello@") && !pub.includes("ab@gmail"), "공개 시트에 원본 이메일");
  assert.strictEqual(priv.emails.rows.length, 3);
  assert.strictEqual(priv.emails.rows[1][2], "hello@naver.com");
  console.log("ok email masking", sheets.tab_final.rows.slice(1).map((r) => r[1]).join(", "));
}

// 9) 예시 사진 실험: events에 variant 열. 예전 헤더로 만든 탭이면 setupSheets가 열만 더한다
{
  const { ctx, sheets } = makeEnv({ gemini: () => geminiText({}) });
  const old = ctx.SpreadsheetApp.getActiveSpreadsheet().insertSheet("events");
  old.rows.push(["id", "server_time", "utm", "event", "value", "device", "page"]);
  old.rows.push(["A", "t", "direct", "visit", "", "mobile", "app"]);
  ctx.setupSheets();
  assert.deepStrictEqual(sheets.events.rows[0], ["id", "server_time", "utm", "event", "value", "device", "page", "variant"]);
  assert.strictEqual(sheets.events.rows[1][3], "visit", "기존 값이 바뀜");
  post(ctx, { action: "insert", table: "events", data: { id: "B", event: "sample_view", value: "s1", variant: "B" } });
  assert.strictEqual(sheets.events.rows[2][7], "B");
  console.log("ok events.variant 열 추가");
}

// 10) 한 줄 후기: 승인 열은 앱에서 못 바꾸고, 연락처는 가리고, 승인한 것만 최신순으로
{
  const { ctx, sheets } = makeEnv({ gemini: () => geminiText({}) });
  ctx.setupSheets();
  const r1 = post(ctx, { action: "insert", table: "reviews", data: { id: "A", text: "  메스꺼운 날 고르기 쉬웠어요  ", show: "1", meals: 3 } });
  assert.strictEqual(r1.ok, true);
  post(ctx, { action: "insert", table: "reviews", data: { id: "B", text: "연락 주세요 010-1234-5678, hello@naver.com" } });
  post(ctx, { action: "insert", table: "reviews", data: { id: "C", text: "아직 승인 안 된 후기" } });
  assert.strictEqual(post(ctx, { action: "insert", table: "reviews", data: { id: "D", text: " " } }).error, "empty");
  const rows = sheets.reviews.rows;
  const col = (k) => rows[0].indexOf(k);
  assert.strictEqual(rows[1][col("text")], "메스꺼운 날 고르기 쉬웠어요");
  assert.strictEqual(rows[1][col("show")], "", "앱에서 보낸 승인 값이 들어감");
  assert.strictEqual(rows[2][col("text")], "연락 주세요 ***-****-****, he****@naver.com");
  // doGet으로는 reviews에 쓰거나 승인 열을 고칠 수 없음
  const g1 = ctx.doGet({ parameter: { action: "insert", table: "reviews", data: JSON.stringify({ id: "X", text: "x", show: 1 }) }, parameters: {} });
  const g2 = ctx.doGet({ parameter: { action: "update", table: "reviews", id: "A", data: JSON.stringify({ show: 1 }) }, parameters: {} });
  assert(g1.text.includes("not_allowed") && g2.text.includes("not_allowed"));
  assert.strictEqual(rows.length, 4);
  // 사람이 시트에서 A(1)와 B(체크박스 TRUE)를 승인
  rows[1][col("show")] = 1;
  rows[2][col("show")] = true;
  const rv = post(ctx, { action: "reviews" });
  assert.strictEqual(rv.ok, true);
  assert.deepStrictEqual(rv.items.map((i) => i.text), ["연락 주세요 ***-****-****, he****@naver.com", "메스꺼운 날 고르기 쉬웠어요"]);
  assert(!JSON.stringify(rv).includes('"id"'), "후기 응답에 id가 나감");
  console.log("ok reviews 승인·가리기·doGet 차단");
}

// 11) Claude API: ANTHROPIC_API_KEY가 있으면 Claude로 보내고, 형식·헤더·응답 해석이 맞는지
{
  const claudeText = (obj) => ({ code: 200, body: { model: "claude-opus-5-5", stop_reason: "end_turn",
    content: [{ type: "thinking", thinking: "" }, { type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj) }] } });
  const { ctx, calls } = makeEnv({ claudeKey: "ck", gemini: (p, n, url) => {
    assert(url.startsWith("https://api.anthropic.com/v1/messages"), url);
    return claudeText({ is_food: true, items: [{ name: "쌀밥", label: "흰쌀밥", grams: 200, eaten: 0.5, confidence: 0.9 }] });
  } });
  const ping = JSON.parse(ctx.doGet({ parameter: { action: "ping" }, parameters: {} }).text);
  assert.strictEqual(ping.provider, "claude");
  assert.strictEqual(ping.model, "claude-opus-5-5");
  const res = post(ctx, { action: "analyze", id: "C1", image: "aGVsbG8=", mime: "image/jpeg" });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const rice = ctx.FOODS.find((f) => f.name === "쌀밥");
  assert.strictEqual(res.items[0].protein, Math.round(rice.prot * 200 * 0.5 / 100 * 10) / 10);
  const c = calls[0];
  assert.strictEqual(c.opt.headers["x-api-key"], "ck");
  assert.strictEqual(c.opt.headers["anthropic-version"], "2026-10-21");
  assert.strictEqual(c.opt.headers["anthropic-beta"], "server-side-fallback-2026-07-01");
  assert.strictEqual(c.body.fallbacks, "default");
  assert.strictEqual(c.body.output_config.effort, "low");
  assert.deepStrictEqual(c.body.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "aGVsbG8=" } });
  const sch = c.body.output_config.format.schema;
  assert.strictEqual(c.body.output_config.format.type, "json_schema");
  assert.strictEqual(sch.additionalProperties, false);
  const item = sch.properties.items.items;
  assert(item.properties.name.enum.includes("기타") && item.properties.name.enum.length === 101);
  assert.deepStrictEqual(item.required, ["name", "label", "grams", "eaten", "confidence"]);
  assert.strictEqual(item.additionalProperties, false);
  assert.strictEqual(item.properties.grams.type, "number");
  // fallbacks를 못 받는 경우(400)에는 빼고 다시
  const e2 = makeEnv({ claudeKey: "ck", gemini: (p, n) => (n === 1 ? { code: 400, body: { error: { message: "fallbacks" } } }
    : claudeText({ is_food: true, items: [{ name: "두부", label: "두부", grams: 150, eaten: 1, confidence: 1 }] })) });
  assert.strictEqual(post(e2.ctx, { action: "analyze", id: "C2", image: "a" }).ok, true);
  assert.strictEqual(e2.calls.length, 2);
  assert.strictEqual(e2.calls[1].body.fallbacks, undefined);
  assert.strictEqual(e2.calls[1].opt.headers["anthropic-beta"], undefined);
  // 거절·글자 응답
  const e3 = makeEnv({ claudeKey: "ck", gemini: () => ({ code: 200, body: { stop_reason: "refusal", content: [] } }) });
  assert.strictEqual(post(e3.ctx, { action: "analyze", id: "C3", image: "a" }).error, "refused");
  const e4 = makeEnv({ claudeKey: "ck", gemini: () => claudeText("두부부터 조금씩 드셔 보세요.") });
  const ph = post(e4.ctx, { action: "phrase", id: "C4", symptom: "메스꺼움", remaining: 30, items: [{ name: "두부", amount: "150g", protein: 12 }] });
  assert.strictEqual(ph.text, "두부부터 조금씩 드셔 보세요.");
  assert.strictEqual(e4.calls[0].body.output_config.format, undefined);
  console.log("ok Claude API 경로 (헤더·사진·JSON Schema·fallbacks·거절)");
}

console.log("백엔드 점검 통과");
