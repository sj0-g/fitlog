/*
 * 핏로그 추천 규칙 (화면·테스트 공용, 외부 호출 없음)
 * 남은 단백질, 투여 경과일, 증상으로 후보를 거른 뒤 단백질이 많은 순으로 3가지를 고른다.
 * 증상 수치 출처: 식약처 위고비 허가사항(68주 임상시험, 이상반응 비율과 지속기간 중앙값)
 */
(function (root) {
  "use strict";

  var SYMPTOMS = [
    { id: "none", label: "괜찮아요", exclude: [], prefer: [], factor: 1,
      tip: "오늘 남은 단백질을 채울 수 있는 음식이에요." },
    { id: "nausea", label: "메스꺼움", exclude: ["greasy", "spicy"], prefer: ["soft"], factor: 0.7,
      tip: "한 번에 조금씩, 천천히 드세요. 기름지거나 양이 많은 음식은 피하는 편이 좋아요.",
      wegovy: { pct: 43.9, median: 8 } },
    { id: "vomit", label: "구토", exclude: ["greasy", "spicy"], prefer: ["soft", "liquid"], factor: 0.6,
      tip: "물을 조금씩 자주 마시고, 속이 가라앉은 뒤 부드러운 음식부터 드세요.",
      wegovy: { pct: 24.5, median: 2 } },
    { id: "diarrhea", label: "설사", exclude: ["greasy", "spicy", "dairy"], prefer: ["soft"], factor: 0.8,
      tip: "수분을 충분히 보충하고, 기름진 음식은 잠시 줄여 보세요.",
      wegovy: { pct: 29.7, median: 3 } },
    { id: "constipation", label: "변비", exclude: ["greasy"], prefer: [], factor: 1, fiber: true,
      tip: "물을 자주 마시고, 채소·과일 같은 식이섬유를 함께 드세요.",
      wegovy: { pct: 24.2, median: 47 } },
    { id: "reflux", label: "속쓰림·더부룩함", exclude: ["greasy", "spicy"], prefer: ["soft"], factor: 0.8,
      tip: "식사 뒤 바로 눕지 말고, 맵거나 기름진 음식은 줄여 보세요." },
    { id: "no_appetite", label: "입맛 없음", exclude: ["greasy"], prefer: ["soft", "liquid"], factor: 0.7,
      tip: "마시거나 떠먹는 음식부터 조금씩 시작해 보세요." }
  ];

  // 음식 추천을 멈추고 상담 안내를 먼저 보여 주는 증상
  var RED_FLAGS = [
    { id: "abd_pain", label: "심한 복통이 계속돼요",
      detail: "등 쪽으로 퍼지는 심한 복통이 계속되면 허가사항에서 급성 췌장염을 의심하는 증상으로 안내돼요." },
    { id: "vomit_severe", label: "구토가 멈추지 않아 물도 못 마셔요",
      detail: "구토·설사로 수분을 많이 잃으면 탈수와 신장 기능 저하로 이어질 수 있어요." },
    { id: "gallbladder", label: "오른쪽 윗배가 아프거나 눈·피부가 노래졌어요",
      detail: "허가사항에서 담석증 등 담낭 질환과 관련된 증상으로 안내돼요." },
    { id: "allergy", label: "얼굴·입술이 붓거나 숨쉬기 힘들어요",
      detail: "심한 알레르기 반응일 수 있어요. 숨쉬기 힘들면 바로 119에 연락하세요." },
    { id: "vision", label: "한쪽 눈이 갑자기 흐려지거나 일부가 안 보여요",
      detail: "통증 없이 한쪽 눈이 갑자기 흐려지거나 시야 일부가 가려지는 증상은 세마글루타이드 등 GLP-1 계열 치료제에서 매우 드물게 보고된 시신경 이상(NAION)과 관련될 수 있어요. 오늘 안과 진료를 받고, 처방한 의료진에게도 알려 주세요." }
  ];

  var DRUGS = {
    wegovy: { label: "위고비", doses: ["0.25mg", "0.5mg", "1mg", "1.7mg", "2.4mg"] },
    mounjaro: { label: "마운자로", doses: ["2.5mg", "5mg", "7.5mg", "10mg", "12.5mg", "15mg"] },
    other: { label: "기타", doses: [] }
  };

  var PROTEIN_PER_KG = 1.2; // 앱 초기값. 사용자가 목표를 직접 바꿀 수 있다
  var MIN_RATIO = 0.5;      // 추천 분량은 기본 분량의 절반 아래로 줄이지 않는다
  var SIDE_FIBER = ["사과", "찐 고구마", "시금치나물", "바나나"]; // 변비일 때 곁들일 식이섬유

  function goalFromWeight(kg) {
    var w = Number(kg);
    if (!(w > 0)) return 0;
    return Math.round(w * PROTEIN_PER_KG);
  }

  function toDate(s) {
    if (s instanceof Date) return new Date(s.getFullYear(), s.getMonth(), s.getDate());
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
    return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  }

  function daysSince(dateStr, today) {
    var a = toDate(dateStr), b = toDate(today || new Date());
    if (!a || !b) return null;
    return Math.round((b - a) / 86400000);
  }

  function dayKey(d) {
    d = d || new Date();
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }

  function symptomById(id) {
    for (var i = 0; i < SYMPTOMS.length; i++) if (SYMPTOMS[i].id === id) return SYMPTOMS[i];
    return null;
  }

  function redFlagById(id) {
    for (var i = 0; i < RED_FLAGS.length; i++) if (RED_FLAGS[i].id === id) return RED_FLAGS[i];
    return null;
  }

  function tagsOf(f) {
    return String(f.tags || "").split(",").filter(Boolean);
  }

  function proteinOf(f, grams) {
    return Math.round(f.prot * grams / 10) / 10;
  }

  // 같은 종류가 겹치지 않게 묶음 이름
  function groupOf(f) {
    var n = f.name;
    if (/달걀|메추리/.test(n)) return "egg";
    if (/두부/.test(n)) return "tofu";
    if (/요구르트|요거트|우유|치즈/.test(n)) return "dairy";
    if (/두유/.test(n)) return "soy";
    if (/닭가슴살/.test(n)) return "chicken";
    if (/죽$/.test(n)) return "porridge";
    if (/국$|탕$/.test(n)) return "soup";
    if (f.cat === "main") return /고등어|연어|삼치|광어|갈치|대구/.test(n) ? "fish" : "meat";
    return f.cat;
  }

  function reasonsOf(f, sym) {
    var t = tagsOf(f), out = [];
    if (f.prot >= 10) out.push("단백질이 많아요");
    if (t.indexOf("soft") >= 0 && sym && sym.prefer.indexOf("soft") >= 0) out.push("부드러워요");
    if (t.indexOf("liquid") >= 0 && sym && sym.prefer.indexOf("liquid") >= 0) out.push("마시기 편해요");
    if (f.fat < 3) out.push("기름기가 적어요");
    if (t.indexOf("spicy") < 0 && sym && sym.exclude.indexOf("spicy") >= 0 && out.length < 3) out.push("맵지 않아요");
    return out.slice(0, 2);
  }

  /*
   * opts: { remaining, symptom, daysSinceDose, eatenToday: [음식 이름], count }
   * 반환: { stop, flag, items: [{food, grams, protein, amount, reasons}], total, notes, side }
   */
  function recommend(foods, opts) {
    opts = opts || {};
    var flag = redFlagById(opts.symptom);
    if (flag) return { stop: true, flag: flag, items: [], total: 0, notes: [] };

    var sym = symptomById(opts.symptom) || SYMPTOMS[0];
    var remaining = Math.max(0, Math.round(Number(opts.remaining) || 0));
    var notes = [];
    if (remaining <= 0) {
      return { stop: false, done: true, items: [], total: 0, notes: ["오늘 목표를 채웠어요. 더 드시지 않아도 괜찮아요."], symptom: sym };
    }

    var exclude = sym.exclude.slice();
    var factor = sym.factor;
    var d = opts.daysSinceDose;
    if (d !== null && d !== undefined && d >= 0 && d <= 2) {
      if (exclude.indexOf("greasy") < 0) exclude.push("greasy");
      factor = Math.min(factor, 0.85);
      notes.push("투여 후 " + d + "일째라 양을 조금 줄이고 기름진 음식은 뺐어요.");
    }
    if (factor < 1) notes.push("평소보다 적은 양으로 제안해요. 나눠 드셔도 돼요.");

    var eaten = opts.eatenToday || [];
    var pool = foods.filter(function (f) { return f.rec; });
    var filtered = pool.filter(function (f) {
      var t = tagsOf(f);
      for (var i = 0; i < exclude.length; i++) if (t.indexOf(exclude[i]) >= 0) return false;
      return true;
    });
    if (filtered.length >= 3) pool = filtered;

    // 남은 양을 2~3가지로 나눴을 때 한 가지가 맡을 양에 가까운 음식을 고른다
    var want = remaining < 15 ? 1 : remaining < 25 ? 2 : (opts.count || 3);
    var target = remaining / want;
    var scored = pool.map(function (f) {
      var grams = Math.max(10, Math.round(f.rec_g * factor / 10) * 10);
      var protein = proteinOf(f, grams);
      var t = tagsOf(f);
      var score = -Math.abs(protein - target) + f.prot * 0.05;
      sym.prefer.forEach(function (p) { if (t.indexOf(p) >= 0) score += 3; });
      if (eaten.indexOf(f.name) >= 0) score -= 6;
      return { food: f, grams: grams, protein: protein, score: score };
    }).sort(function (a, b) { return b.score - a.score || a.food.id.localeCompare(b.food.id); });

    var picked = [], groups = {}, total = 0;
    for (var i = 0; i < scored.length && picked.length < want; i++) {
      var g = groupOf(scored[i].food);
      if (groups[g]) continue;
      groups[g] = true;
      picked.push(scored[i]);
      total += scored[i].protein;
    }

    // 합이 남은 양보다 꽤 많으면 분량을 함께 줄인다 (기본 분량의 절반까지)
    var ratio = total > remaining * 1.25 ? Math.max(MIN_RATIO, remaining / total) : 1;
    total = 0;
    var items = picked.map(function (p) {
      var f = p.food;
      var grams = ratio < 1 ? Math.max(10, Math.round(p.grams * ratio / 10) * 10) : p.grams;
      var protein = proteinOf(f, grams);
      total += protein;
      return { food: f, grams: grams, protein: protein, amount: grams === f.rec_g ? f.rec_unit : "", reasons: reasonsOf(f, sym) };
    });

    var side = null;
    if (sym.fiber) {
      side = SIDE_FIBER.map(function (n) {
        for (var k = 0; k < foods.length; k++) if (foods[k].name === n) return foods[k];
        return null;
      }).filter(Boolean);
    }

    return { stop: false, items: items, total: Math.round(total * 10) / 10, notes: notes, side: side, symptom: sym };
  }

  /* 같은 증상을 처음 기록한 날부터 오늘까지 며칠째인지 (최근 60일 기록에서) */
  function symptomDay(log, symptomId, today) {
    var first = null;
    var t = toDate(today || new Date());
    (log || []).forEach(function (r) {
      if (r.symptom !== symptomId) return;
      var dd = toDate(r.date);
      if (!dd || (t - dd) / 86400000 > 60) return;
      if (!first || dd < first) first = dd;
    });
    return first ? Math.round((t - first) / 86400000) + 1 : 1;
  }

  var api = {
    SYMPTOMS: SYMPTOMS, RED_FLAGS: RED_FLAGS, DRUGS: DRUGS, PROTEIN_PER_KG: PROTEIN_PER_KG,
    goalFromWeight: goalFromWeight, daysSince: daysSince, dayKey: dayKey, symptomById: symptomById,
    redFlagById: redFlagById, recommend: recommend, symptomDay: symptomDay, proteinOf: proteinOf, tagsOf: tagsOf
  };
  root.FitRules = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
