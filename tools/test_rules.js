// 추천 규칙(site/js/rules.js) 점검. 실행: node tools/test_rules.js
const assert = require("assert");
const R = require("../site/js/rules.js");
const foods = require("../site/data/foods.json");
const byName = Object.fromEntries(foods.map((f) => [f.name, f]));
const tags = (f) => String(f.tags).split(",");

// 목표 단백질: 체중 1kg당 1.2g
assert.strictEqual(R.goalFromWeight(67), 80);
assert.strictEqual(R.daysSince("2026-11-29", "2026-12-02"), 3);

// 위험 증상이면 음식 추천을 멈춘다
for (const f of R.RED_FLAGS) {
  const r = R.recommend(foods, { remaining: 40, symptom: f.id, daysSinceDose: 3 });
  assert.strictEqual(r.stop, true);
  assert.strictEqual(r.items.length, 0);
}

// 증상별로 빼야 할 꼬리표가 들어간 음식이 나오지 않는다
for (const s of R.SYMPTOMS) {
  const r = R.recommend(foods, { remaining: 38, symptom: s.id, daysSinceDose: 5 });
  assert.strictEqual(r.items.length, 3, s.id);
  for (const it of r.items) {
    for (const ex of s.exclude) assert(!tags(it.food).includes(ex), `${s.id}: ${it.food.name}에 ${ex}`);
    assert.strictEqual(it.protein, Math.round(byName[it.food.name].prot * it.grams / 10) / 10);
  }
  assert(new Set(r.items.map((i) => i.food.name)).size === 3, "같은 음식 중복");
  assert(r.total <= 38 * 1.25 + 5, `${s.id} 합계가 너무 큼: ${r.total}`);
}

// 투여 후 2일 이내면 기름진 음식을 빼고 양을 줄인다
const d1 = R.recommend(foods, { remaining: 38, symptom: "none", daysSinceDose: 1 });
assert(d1.items.every((i) => !tags(i.food).includes("greasy")));
assert(d1.notes.some((t) => t.includes("투여 후 1일째")));

// 오늘 먹은 음식은 뒤로 밀린다
const base = R.recommend(foods, { remaining: 38, symptom: "none", daysSinceDose: 5 });
const again = R.recommend(foods, { remaining: 38, symptom: "none", daysSinceDose: 5, eatenToday: [base.items[0].food.name] });
assert(!again.items.some((i) => i.food.name === base.items[0].food.name));

// 조금 남으면 한 가지, 다 채웠으면 추천 없음
assert.strictEqual(R.recommend(foods, { remaining: 8, symptom: "none" }).items.length, 1);
assert.strictEqual(R.recommend(foods, { remaining: 0, symptom: "none" }).done, true);

// 변비면 식이섬유 음식을 곁들인다
assert(R.recommend(foods, { remaining: 38, symptom: "constipation" }).side.length > 0);

// 같은 증상 기록이 며칠째인지
assert.strictEqual(R.symptomDay([{ symptom: "nausea", date: "2026-11-26" }], "nausea", "2026-12-02"), 7);

console.log("추천 규칙 점검 통과:", base.items.map((i) => `${i.food.name} ${i.grams}g(${i.protein}g)`).join(", "));
