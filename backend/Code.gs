/*
 * 핏로그 백엔드 (Google Apps Script 웹 앱)
 *
 * doGet  : 수업 코드(codes.html) 방식의 read / insert / update / delete. 랜딩페이지 방문·이메일 기록에 씀
 *          ?action=ping 으로 상태 확인
 * doPost : 본문은 JSON 문자열 (브라우저에서 Content-Type: text/plain 으로 보냄)
 *   {action:"analyze", id, image, mime}   식사 사진 → AI(Claude 또는 Gemini)가 음식·담긴 양·먹은 비율 인식 → Foods.gs 값으로 단백질 계산
 *   {action:"phrase", id, symptom, items}  추천 후보를 안내 문장 한 줄로 다듬기 (실패해도 화면은 기본 문장을 씀)
 *   {action:"insert", table, data}         users / meals / symptoms / events / tab_final / reviews 에 한 줄 추가
 *   {action:"reviews"}                     reviews 탭에서 show 열을 승인(1·체크)한 후기만 최신 6개
 *
 * 스크립트 속성 (프로젝트 설정 → 스크립트 속성). AI 키는 둘 중 하나만 있어도 되고, 둘 다 있으면 Claude를 쓴다
 *   ANTHROPIC_API_KEY  Claude API 키 (platform.claude.com에서 발급)
 *   CLAUDE_MODEL       선택. 기본값 claude-opus-5-5
 *   GEMINI_API_KEY     Gemini API 키 (Google AI Studio에서 발급). Claude 키가 없을 때 사용
 *   GEMINI_MODEL       선택. 기본값 gemini-3.8-flash
 *   SHEET_URL          선택. 비우면 이 스크립트가 붙어 있는 스프레드시트를 씀
 *
 * 처음 한 번: setupSheets 실행 → 탭과 1행 헤더 생성, foods 탭 채움
 * 코드를 고친 뒤에는 [배포 → 배포 관리 → 편집 → 새 버전]으로 다시 배포해야 반영된다.
 * 사진은 AI API로 보내 분석만 하고 어디에도 저장하지 않는다.
 * 공개 시트의 tab_final에는 이메일을 가려서(he****@naver.com) 남기고, 원래 주소는
 * setupSheets가 만든 비공개 시트(스크립트 속성 PRIVATE_SHEET_ID)에만 남긴다.
 */

var DEFAULT_MODEL = "gemini-3.8-flash";
var DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

var TABS = {
  visitors:  ["id", "landingUrl", "ip", "referer", "time_stamp", "utm", "device"],
  tab_final: ["id", "email", "advice"],
  users:     ["id", "server_time", "weight", "dose_date", "drug", "dose", "goal_g", "utm", "device"],
  meals:     ["id", "server_time", "source", "items", "protein_g", "kcal", "ai_ms", "edited"],
  symptoms:  ["id", "server_time", "symptom", "days_since_dose", "remaining_g", "recommended"],
  events:    ["id", "server_time", "utm", "event", "value", "device", "page", "variant"],
  foods:     ["id", "name", "aliases", "cat", "tags", "serving_g", "prot", "kcal", "fat", "basis"],
  // 한 줄 후기. show는 사람이 시트에서 직접 1(또는 체크)로 바꿔야 화면에 나온다. 앱에서 보낸 값은 무시
  reviews:   ["id", "server_time", "text", "meals", "utm", "device", "variant", "show"]
};

// doPost insert로 쓸 수 있는 탭 (foods·visitors는 화면에서 쓰지 않음)
var WRITABLE = ["users", "meals", "symptoms", "events", "tab_final", "reviews"];
// doGet(수업 코드 방식)으로는 소개 페이지가 쓰는 탭에만 insert를 열고, update·delete는 막는다
// (reviews의 승인 열이나 실험 기록을 밖에서 고치지 못하게)
var GET_WRITABLE = ["visitors", "tab_final"];

// 남용 방지: 사용자별 시간당, 전체 하루 분석 횟수
var LIMIT_PER_USER_HOUR = 30;
var LIMIT_PER_DAY = 500;

/* ---------- 처음 한 번 실행 ---------- */
function setupSheets() {
  var db = db_();
  for (var name in TABS) {
    var sheet = db.getSheetByName(name) || db.insertSheet(name);
    if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight("bold");
      sheet.setFrozenRows(1);
    } else if (name !== "visitors" && name !== "tab_final") {
      // 이미 만든 탭에 새 열(예: events.variant)이 생겼으면 오른쪽 끝에 헤더만 더한다. 기존 값은 그대로 둔다
      var have = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
      var miss = TABS[name].filter(function (h) { return have.indexOf(h) < 0; });
      if (miss.length) sheet.getRange(1, have.length + 1, 1, miss.length).setValues([miss]).setFontWeight("bold");
    }
  }
  var foods = db.getSheetByName("foods");
  if (foods.getLastRow() <= 1) {
    var rows = FOODS.map(function (f) {
      return TABS.foods.map(function (k) { return f[k]; });
    });
    foods.getRange(2, 1, rows.length, TABS.foods.length).setValues(rows);
  }
  var first = db.getSheetByName("시트1") || db.getSheetByName("Sheet1");
  if (first && first.getLastRow() === 0 && db.getSheets().length > 1) db.deleteSheet(first);

  // 이메일 원본을 둘 비공개 시트 (내 드라이브에 만들어지며 공유하지 않음)
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty("PRIVATE_SHEET_ID")) {
    var priv = SpreadsheetApp.create("핏로그 이메일 (비공개)");
    priv.getSheets()[0].setName("emails").appendRow(["id", "server_time", "email", "advice"]);
    props.setProperty("PRIVATE_SHEET_ID", priv.getId());
  }
}

/* AI 연결 확인용: 편집기에서 실행하면 로그에 결과가 찍힌다 (Claude 키가 있으면 Claude, 없으면 Gemini) */
function testAI() {
  var out = callLLM_([{ text: "한국어로 '연결됐어요'라고만 답하세요." }], null);
  Logger.log(provider_() + " " + model_() + " → " + JSON.stringify(out));
}
function testGemini() { testAI(); }

/* ---------- GET (수업 코드 방식) ---------- */
function doGet(req) {
  var action = req.parameter.action;
  if (action === "ping") {
    return json_({ ok: true, provider: provider_(), model: model_(), hasKey: !!key_(), foods: FOODS.length });
  }
  if (action === "update" || action === "delete" ||
      (action === "insert" && GET_WRITABLE.indexOf(req.parameter.table) < 0)) {
    return response().jsonp(req, { success: false, data: { error: "not_allowed" } });
  }
  var table = db_().getSheetByName(req.parameter.table);
  var ret;
  switch (action) {
    case "read":   ret = Read(req, table); break;
    case "insert": ret = Insert(req, table); break;
    case "update": ret = Update(req, table); break;
    case "delete": ret = Delete(req, table); break;
    default: ret = { success: false, data: { error: "unknown action" } };
  }
  return response().jsonp(req, ret);
}

/* ---------- POST ---------- */
function doPost(e) {
  var body;
  try {
    body = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: "bad_json" });
  }
  try {
    switch (body.action) {
      case "analyze": return json_(analyzeMeal_(body));
      case "phrase":  return json_(phrase_(body));
      case "insert":  return json_(insertRow_(body.table, body.data));
      case "reviews": return json_(reviews_());
      case "ping":    return json_({ ok: true, provider: provider_(), model: model_(), hasKey: !!key_(), foods: FOODS.length });
      default:        return json_({ ok: false, error: "unknown_action" });
    }
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

/* ---------- 코어: 식사 사진 분석 ---------- */
function analyzeMeal_(body) {
  if (!key_()) return { ok: false, error: "no_key" };
  if (!body.image || String(body.image).length > 3000000) return { ok: false, error: "bad_image" };
  if (!allow_(body.id)) return { ok: false, error: "rate_limited" };

  var names = FOODS.map(function (f) { return f.name; });
  var prompt =
    "이 사진은 한 끼 식사입니다. 사진에 보이는 음식을 하나씩 찾아 주세요.\n" +
    "- name: 아래 목록에서 가장 가까운 이름 하나. 목록에 비슷한 것이 없으면 '기타'\n" +
    "- label: 사진에서 보이는 그대로의 음식 이름 (예: 닭가슴살 구이)\n" +
    "- grams: 그릇에 담긴 양의 추정 무게(g). 국·음료는 ml를 g으로 봅니다\n" +
    "- eaten: 담긴 양 중 먹은 비율(0~1). 식사 전 사진이면 1, 먹고 남은 그릇이 보이면 남은 양을 보고 추정\n" +
    "- confidence: 0~1\n" +
    "음식이 아닌 사진이면 is_food를 false로, items는 빈 배열로 답하세요. 영양값은 계산하지 마세요.\n" +
    "목록: " + names.join(", ");

  var schema = {
    type: "OBJECT",
    properties: {
      is_food: { type: "BOOLEAN" },
      items: {
        type: "ARRAY",
        items: {
          type: "OBJECT",
          properties: {
            name: { type: "STRING", enum: names.concat(["기타"]) },
            label: { type: "STRING" },
            grams: { type: "NUMBER" },
            eaten: { type: "NUMBER" },
            confidence: { type: "NUMBER" }
          },
          required: ["name", "label", "grams", "eaten"]
        }
      }
    },
    required: ["is_food", "items"]
  };

  var t0 = Date.now();
  var parts = [
    { inline_data: { mime_type: body.mime || "image/jpeg", data: body.image } },
    { text: prompt }
  ];
  var res = callLLM_(parts, schema);
  if (!res.ok) return res;

  var parsed;
  try {
    parsed = JSON.parse(stripFence_(res.text));
  } catch (err) {
    return { ok: false, error: "bad_model_output" };
  }
  var items = (parsed.items || []).slice(0, 8).map(toItem_);
  var total = items.reduce(function (s, it) { return s + (it.protein || 0); }, 0);
  return {
    ok: true,
    is_food: parsed.is_food !== false,
    items: items,
    protein_g: round1_(total),
    model: res.model,
    ms: Date.now() - t0
  };
}

/* 모델이 고른 이름을 Foods.gs 값과 묶어 단백질을 계산한다 (단백질 수치는 모델이 만들지 않음) */
function toItem_(it) {
  var grams = clamp_(Number(it.grams) || 0, 0, 2000);
  var eaten = clamp_(it.eaten === undefined ? 1 : Number(it.eaten), 0, 1);
  var food = foodByName_(it.name);
  var out = {
    name: food ? food.name : "기타",
    food_id: food ? food.id : "",
    label: String(it.label || "").slice(0, 40),
    grams: Math.round(grams),
    eaten: Math.round(eaten * 100) / 100,
    confidence: it.confidence === undefined ? null : Math.round(clamp_(Number(it.confidence), 0, 1) * 100) / 100
  };
  if (food) {
    out.prot_100 = food.prot;
    out.protein = round1_(food.prot * grams * eaten / 100);
    out.kcal = Math.round(food.kcal * grams * eaten / 100);
  } else {
    out.prot_100 = null;
    out.protein = 0;
    out.kcal = 0;
  }
  return out;
}

/* ---------- 추천 문장 다듬기 (선택) ---------- */
function phrase_(body) {
  if (!key_()) return { ok: false, error: "no_key" };
  if (!allow_(body.id)) return { ok: false, error: "rate_limited" };
  var items = (body.items || []).slice(0, 3).map(function (x) {
    return String(x.name).slice(0, 20) + " " + String(x.amount || "").slice(0, 20) + "(단백질 " + Number(x.protein || 0) + "g)";
  });
  var prompt =
    "GLP-1 비만치료제 사용자에게 다음 끼니를 안내하는 한 줄을 쓰세요.\n" +
    "조건: 해요체, 70자 이내, 진단·약 용량·효과 언급 금지, 목록에 없는 음식 추가 금지, 숫자는 바꾸지 말 것.\n" +
    "현재 증상: " + String(body.symptom || "없음").slice(0, 20) + "\n" +
    "남은 단백질: " + Number(body.remaining || 0) + "g\n" +
    "추천 음식: " + items.join(", ");
  var res = callLLM_([{ text: prompt }], null);
  if (!res.ok) return res;
  return { ok: true, text: stripFence_(res.text).replace(/\s+/g, " ").trim().slice(0, 120) };
}

/* ---------- AI 호출: ANTHROPIC_API_KEY가 있으면 Claude, 없으면 Gemini ----------
 * parts는 Gemini 형식([{inline_data:{mime_type,data}}, {text}])으로 받고, Claude로 보낼 때 바꾼다.
 * schema도 Gemini 형식(type 대문자)으로 하나만 두고, Claude용 JSON Schema는 jsonSchema_로 만든다. */
function callLLM_(parts, schema) {
  return provider_() === "claude" ? callClaude_(parts, schema) : callGemini_(parts, schema);
}

function callClaude_(parts, schema) {
  var model = model_();
  var content = parts.map(function (p) {
    if (p.inline_data) {
      return { type: "image", source: { type: "base64", media_type: p.inline_data.mime_type, data: p.inline_data.data } };
    }
    return { type: "text", text: p.text };
  });
  var payload = {
    model: model,
    max_tokens: 8000,
    messages: [{ role: "user", content: content }],
    // 사진 속 음식 고르기·한 줄 문장이라 깊은 추론이 필요 없어 effort는 low (응답 시간 단축)
    output_config: { effort: "low" },
    // 안전 분류기가 요청을 거절하면 서버가 같은 요청을 다른 모델로 다시 돌린다
    fallbacks: "default"
  };
  if (schema) payload.output_config.format = { type: "json_schema", schema: jsonSchema_(schema) };

  var resp = fetchClaude_(payload, "server-side-fallback-2026-07-01");
  if (resp.code === 400) {
    // 계정·모델이 fallbacks를 받지 않으면 빼고, 그래도 안 되면 구조화 출력 없이 한 번 더
    delete payload.fallbacks;
    resp = fetchClaude_(payload, null);
    if (resp.code === 400 && schema) {
      delete payload.output_config.format;
      resp = fetchClaude_(payload, null);
    }
  }
  if (resp.code !== 200) {
    return { ok: false, error: "claude_" + resp.code, detail: String(resp.body).slice(0, 300) };
  }
  var data = JSON.parse(resp.body);
  if (data.stop_reason === "refusal") return { ok: false, error: "refused" };
  if (data.stop_reason === "max_tokens") return { ok: false, error: "max_tokens" };
  // 생각 블록이 앞에 올 수 있으므로 text 블록만 모은다
  var text = (data.content || []).filter(function (b) { return b.type === "text"; })
    .map(function (b) { return b.text; }).join("");
  if (!text) return { ok: false, error: "empty_output" };
  return { ok: true, text: text, model: data.model || model };
}

function fetchClaude_(payload, beta) {
  var headers = { "x-api-key": key_(), "anthropic-version": "2026-10-21" };
  if (beta) headers["anthropic-beta"] = beta;
  var r = UrlFetchApp.fetch("https://api.anthropic.com/v1/messages", {
    method: "post",
    contentType: "application/json",
    headers: headers,
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  return { code: r.getResponseCode(), body: r.getContentText() };
}

/* Gemini 형식 스키마 → JSON Schema (type 소문자, 객체는 모든 속성 required + additionalProperties false) */
function jsonSchema_(s) {
  var out = {};
  var t = String(s.type || "").toLowerCase();
  if (t) out.type = t;
  if (s.enum) out.enum = s.enum;
  if (t === "object") {
    out.properties = {};
    for (var k in s.properties) out.properties[k] = jsonSchema_(s.properties[k]);
    out.required = Object.keys(s.properties);
    out.additionalProperties = false;
  }
  if (t === "array") out.items = jsonSchema_(s.items);
  return out;
}

function callGemini_(parts, schema) {
  var model = model_();
  var url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
  var cfg = schema ? { responseMimeType: "application/json", responseSchema: schema } : {};
  var payload = { contents: [{ role: "user", parts: parts }], generationConfig: cfg };

  var resp = fetchGemini_(url, payload);
  // 구조화 출력 설정을 받지 않는 모델이면 JSON 형식만 지정해 한 번 더
  if (resp.code === 400 && schema) {
    payload.generationConfig = { responseMimeType: "application/json" };
    resp = fetchGemini_(url, payload);
  }
  if (resp.code !== 200) {
    return { ok: false, error: "gemini_" + resp.code, detail: String(resp.body).slice(0, 300) };
  }
  var data = JSON.parse(resp.body);
  var cand = data.candidates && data.candidates[0];
  var text = cand && cand.content && cand.content.parts
    ? cand.content.parts.map(function (p) { return p.text || ""; }).join("")
    : "";
  if (!text) return { ok: false, error: "empty_output", detail: cand ? cand.finishReason : "" };
  return { ok: true, text: text, model: model };
}

function fetchGemini_(url, payload) {
  var r = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    headers: { "x-goog-api-key": key_() },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  return { code: r.getResponseCode(), body: r.getContentText() };
}

/* ---------- 한 줄 추가 (doPost) ---------- */
function insertRow_(tableName, data) {
  if (WRITABLE.indexOf(tableName) < 0) return { ok: false, error: "table_not_allowed" };
  var sheet = db_().getSheetByName(tableName);
  if (!sheet) return { ok: false, error: "no_table" };
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  data = data || {};
  if (tableName === "tab_final") data = protectEmail_(data);
  if (tableName === "reviews") {
    data = cleanReview_(data);
    if (data.text.length < 2) return { ok: false, error: "empty" };
  }
  var row = headers.map(function (h) {
    if (h === "server_time") return new Date();
    var v = data[h];
    if (v === undefined || v === null) return "";
    if (typeof v === "object") v = JSON.stringify(v);
    v = String(v).slice(0, 2000);
    // 시트가 =, +, -, @로 시작하는 값을 수식으로 읽지 않도록
    return /^[=+\-@]/.test(v) && isNaN(Number(v)) ? "'" + v : v;
  });
  sheet.appendRow(row);
  return { ok: true };
}

/* ---------- 수업 코드 (doGet용) ---------- */
function Read(request, table) {
  var request_id = Number(request.parameter.id);
  return { success: true, data: _read(table, request_id) };
}

function Insert(request, table) {
  var last_col = table.getLastColumn();
  var headers = table.getRange(1, 1, 1, last_col).getValues()[0];
  var data = JSON.parse(request.parameter.data);
  var result = {};
  try {
    if (table.getName() === "tab_final") data = protectEmail_(data);
    table.appendRow(prepareRow(data, headers));
    result.success = true;
    result.data = data;
  } catch (error) {
    result.success = false;
    result.data = { error: error.message };
  }
  return result;
}

function Update(request, table) {
  var headers = table.getRange(1, 1, 1, table.getLastColumn()).getValues()[0];
  var current_data = _read(table, Number(request.parameter.id));
  var data = JSON.parse(request.parameter.data);
  var result = {};
  try {
    for (var key in data) {
      table.getRange(current_data.row, headers.indexOf(key) + 1).setValue(data[key]);
      current_data[key] = data[key];
    }
    result.success = true;
    result.data = current_data;
  } catch (error) {
    result.success = false;
    result.data = { error: error.message };
  }
  return result;
}

function Delete(request, table) {
  var current_data = _read(table, Number(request.parameter.id));
  table.deleteRow(current_data.row);
  return { success: true, data: current_data };
}

function response() {
  return {
    json: function (data) {
      return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
    },
    jsonp: function (req, data) {
      return ContentService.createTextOutput(req.parameters.callback + "(" + JSON.stringify(data) + ")")
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
  };
}

function _read(sheet, id) {
  var data = sheet.getDataRange().getValues();
  var header = data.shift();
  var result = data.map(function (row, indx) {
    var reduced = header.reduce(function (acc, col, i) { acc[col] = row[i]; return acc; }, {});
    reduced.row = indx + 2;
    return reduced;
  });
  if (id) {
    return result.filter(function (r) { return r.id === id; }).shift();
  }
  return result;
}

/* 시트 헤더 순서대로 값 정렬. 헤더에 있는 필드가 빠지면 에러 (수업 코드 규칙) */
function prepareRow(obj, order) {
  return order.map(function (h) {
    if (typeof obj[h] === "undefined") throw new Error("The attribute/column <" + h + "> is missing.");
    return obj[h];
  });
}

/* ---------- 도움 함수 ---------- */
function db_() {
  var url = PropertiesService.getScriptProperties().getProperty("SHEET_URL");
  return url ? SpreadsheetApp.openByUrl(url) : SpreadsheetApp.getActiveSpreadsheet();
}

function provider_() {
  var p = PropertiesService.getScriptProperties();
  if (p.getProperty("ANTHROPIC_API_KEY")) return "claude";
  if (p.getProperty("GEMINI_API_KEY")) return "gemini";
  return "";
}

function key_() {
  var p = PropertiesService.getScriptProperties();
  return (provider_() === "claude" ? p.getProperty("ANTHROPIC_API_KEY") : p.getProperty("GEMINI_API_KEY")) || "";
}

function model_() {
  var p = PropertiesService.getScriptProperties();
  if (provider_() === "claude") return p.getProperty("CLAUDE_MODEL") || DEFAULT_CLAUDE_MODEL;
  return p.getProperty("GEMINI_MODEL") || DEFAULT_MODEL;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function foodByName_(name) {
  for (var i = 0; i < FOODS.length; i++) {
    if (FOODS[i].name === name) return FOODS[i];
  }
  return null;
}

function allow_(id) {
  var cache = CacheService.getScriptCache();
  var hour = Utilities.formatDate(new Date(), "Asia/Seoul", "yyyyMMddHH");
  var day = hour.slice(0, 8);
  var uKey = "u_" + String(id || "anon").slice(0, 12) + "_" + hour;
  var dKey = "d_" + day;
  var u = Number(cache.get(uKey) || 0);
  var d = Number(cache.get(dKey) || 0);
  if (u >= LIMIT_PER_USER_HOUR || d >= LIMIT_PER_DAY) return false;
  cache.put(uKey, String(u + 1), 3600);
  cache.put(dKey, String(d + 1), 21600);
  return true;
}

/* 이메일 원본은 비공개 시트에만 두고, 공개 시트에는 가린 주소를 넘긴다 */
function protectEmail_(data) {
  var email = String(data.email || "").trim();
  var id = PropertiesService.getScriptProperties().getProperty("PRIVATE_SHEET_ID");
  if (email && id) {
    SpreadsheetApp.openById(id).getSheetByName("emails").appendRow([String(data.id || ""), new Date(), email, String(data.advice || "")]);
  }
  var copy = {};
  for (var k in data) copy[k] = data[k];
  copy.email = maskEmail_(email);
  return copy;
}

/* 후기: 공백 정리, 200자, 이메일·전화번호 가림, 승인 열은 비움 */
function cleanReview_(data) {
  var copy = {};
  for (var k in data) copy[k] = data[k];
  copy.text = maskPII_(String(data.text || "").replace(/\s+/g, " ").trim()).slice(0, 200);
  copy.show = "";
  return copy;
}
function maskPII_(s) {
  return String(s)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, function (m) { return maskEmail_(m); })
    .replace(/0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}/g, "***-****-****");
}
/* 승인된 후기 최신 6개. 1분 캐시 */
function reviews_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get("reviews");
  if (hit) return JSON.parse(hit);
  var sheet = db_().getSheetByName("reviews");
  var items = [];
  if (sheet && sheet.getLastRow() > 1) {
    var rows = sheet.getDataRange().getValues();
    var h = rows.shift();
    var iText = h.indexOf("text"), iShow = h.indexOf("show"), iTime = h.indexOf("server_time");
    items = rows.filter(function (r) {
      return /^(1|y|yes|o|true)$/i.test(String(r[iShow]).trim()) && String(r[iText]).trim();
    }).reverse().slice(0, 6).map(function (r) {
      var t = r[iTime];
      var isDate = Object.prototype.toString.call(t) === "[object Date]";
      return { text: maskPII_(String(r[iText])).slice(0, 200), date: isDate ? Utilities.formatDate(t, "Asia/Seoul", "yyyy-MM-dd") : "" };
    });
  }
  var out = { ok: true, items: items };
  cache.put("reviews", JSON.stringify(out), 60);
  return out;
}

function maskEmail_(email) {
  var at = email.indexOf("@");
  if (at < 1) return email ? "****" : "";
  return email.slice(0, Math.min(2, at)) + "****" + email.slice(at);
}

function stripFence_(s) {
  return String(s).replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "");
}

function clamp_(v, lo, hi) {
  return Math.max(lo, Math.min(hi, isNaN(v) ? lo : v));
}

function round1_(v) {
  return Math.round(v * 10) / 10;
}
