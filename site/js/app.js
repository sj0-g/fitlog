/* 핏로그 코어 화면: 온보딩 → 오늘 → 사진 분석·수정 → 몸 상태 → 다음 끼니 추천 */
(function () {
  "use strict";

  var CFG = window.FITLOG_CONFIG || {};
  var R = window.FitRules;
  var qs = new URLSearchParams(location.search);
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) || location.protocol === "file:";
  var MOCK = qs.get("mock") === "1" || !CFG.API_URL;
  // 로컬에서만 ?api=<웹 앱 주소>로 다른 백엔드(내 배포·테스트 서버)를 붙여 볼 수 있다
  var API = (LOCAL && qs.get("api")) || CFG.API_URL;
  // 로컬 테스트·시연 모드·?nolog=1 에서는 시트에 기록하지 않는다 (검정 데이터 오염 방지)
  var LOG = !MOCK && !LOCAL && qs.get("nolog") !== "1";
  var STORE_KEY = "fitlog_v1";
  var CATS = [
    { id: "all", label: "전체" }, { id: "staple", label: "밥·면·빵" }, { id: "soup", label: "국·찌개" },
    { id: "main", label: "고기·생선" }, { id: "protein", label: "달걀·두부" }, { id: "dairy", label: "유제품·두유" },
    { id: "side", label: "반찬·과일" }
  ];
  var EATEN = [{ v: 1, t: "전부" }, { v: 0.75, t: "3/4" }, { v: 0.5, t: "절반" }, { v: 0.25, t: "1/4" }];
  var DAYS = ["일", "월", "화", "수", "목", "금", "토"];

  // 예시 사진 (B그룹: 시작 화면과 기록이 없는 홈). 단백질은 실제 사진과 똑같이 식약처 DB로 계산한다.
  // 사진은 이미지 생성 모델로 만든 예시 이미지이며 화면에 '예시 사진'으로 표시한다 (기말/예시사진_프롬프트.md)
  var SAMPLES = [
    { id: "s1", src: "img/sample/s1.jpg", title: "고등어구이 집밥",
      items: [
        { name: "고등어구이", label: "고등어구이 한 토막", grams: 150, eaten: 1 },
        { name: "잡곡밥", label: "잡곡밥 한 공기", grams: 210, eaten: 0.5 },
        { name: "두부 된장국", label: "두부 된장국", grams: 250, eaten: 0.5 },
        { name: "시금치나물", label: "시금치나물", grams: 50, eaten: 1 },
        { name: "배추김치", label: "배추김치", grams: 40, eaten: 1 }
      ] },
    { id: "s2", src: "img/sample/s2.jpg", title: "순두부찌개와 밥",
      items: [
        { name: "순두부찌개", label: "순두부찌개 한 뚝배기", grams: 400, eaten: 0.75 },
        { name: "쌀밥", label: "공깃밥", grams: 210, eaten: 0.5 },
        { name: "콩나물무침", label: "콩나물무침", grams: 50, eaten: 1 },
        { name: "배추김치", label: "배추김치", grams: 40, eaten: 1 }
      ] },
    { id: "s3", src: "img/sample/s3.jpg", title: "달걀·요거트 아침",
      items: [
        { name: "삶은 달걀", label: "삶은 달걀 2개", grams: 100, eaten: 1 },
        { name: "그릭요거트", label: "그릭요거트 한 그릇", grams: 100, eaten: 1 },
        { name: "두유", label: "두유 한 컵", grams: 190, eaten: 1 },
        { name: "바나나", label: "바나나 반 개", grams: 60, eaten: 1 }
      ] }
  ];

  var FOODS = [], BY_NAME = {}, fuse = null;
  var state = load();
  var draft = null;          // 확인 중인 식사
  var chart = null;
  var sheetCb = null, sheetCat = "all";
  var symSel = "none";
  var goalTouched = false;

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  /* ---------- 방문자 id·채널 (랜딩페이지와 같은 쿠키) ---------- */
  function getCookie(name) {
    var parts = ("; " + document.cookie).split("; " + name + "=");
    return parts.length === 2 ? parts.pop().split(";").shift() : "";
  }
  function setCookie(name, value, days) {
    var d = new Date();
    d.setTime(d.getTime() + days * 86400000);
    document.cookie = name + "=" + value + "; expires=" + d.toUTCString() + "; path=/";
  }
  var uid = getCookie("user");
  if (!uid) {
    uid = Math.random().toString(36).substring(2, 8).toUpperCase();
    setCookie("user", uid, 180);
  }
  var utm = qs.get("utm") || sGet("fitlog_utm") || "direct";
  sSet("fitlog_utm", utm);
  var device = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent) ? "mobile" : "desktop";

  // 예시 사진 실험: 처음 온 방문자를 A(빈 화면 그대로) / B(예시 사진 3장)로 무작위 배정하고 쿠키로 유지한다.
  // ?ab=A, ?ab=B 는 시연·채점용 강제 지정. 이때는 variant 끝에 !를 붙여 남기고 분석에서 뺀다.
  var abForced = /^[AB]$/i.test(qs.get("ab") || "");
  var AB = abForced ? qs.get("ab").toUpperCase() : getCookie("fl_ab");
  if (!abForced && AB !== "A" && AB !== "B") {
    AB = Math.random() < 0.5 ? "A" : "B";
    setCookie("fl_ab", AB, 180);
  }
  var variant = AB + (abForced ? "!" : "");

  function sGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  function sSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* 무시 */ } }

  /* ---------- 저장 (이 기기) ---------- */
  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY));
      if (s && typeof s === "object") {
        return { profile: s.profile || null, meals: s.meals || [], symptoms: s.symptoms || [], reviewed: !!s.reviewed, eyeChecks: s.eyeChecks || [] };
      }
    } catch (e) { /* 무시 */ }
    return { profile: null, meals: [], symptoms: [], reviewed: false, eyeChecks: [] };
  }
  function save() {
    var cut = R.dayKey(new Date(Date.now() - 90 * 86400000));
    state.meals = state.meals.filter(function (m) { return m.date >= cut; });
    state.symptoms = state.symptoms.filter(function (m) { return m.date >= cut; });
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* 무시 */ }
  }

  /* ---------- 백엔드 ---------- */
  function post(body, timeoutMs) {
    var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 15000) : null;
    return fetch(API, { method: "POST", body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        if (!r.ok) throw new Error("http_" + r.status);
        return r.json();
      })
      .catch(function (e) {
        throw new Error(e && e.name === "AbortError" ? "timeout" : e && e.name === "TypeError" ? "network" : (e && e.message) || "network");
      })
      .finally(function () { if (timer) clearTimeout(timer); });
  }
  function logRow(table, data) {
    if (!LOG) return;
    data.id = uid;
    post({ action: "insert", table: table, data: data }, 15000).catch(function () { /* 기록 실패는 화면에 알리지 않음 */ });
  }
  function track(event, value) {
    logRow("events", { utm: utm, event: event, value: value === undefined ? "" : value, device: device, page: "app", variant: variant });
  }

  /* ---------- 도움 함수 ---------- */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function r1(v) { return Math.round(v * 10) / 10; }
  function fmt(v) { return Number.isInteger(r1(v)) ? String(r1(v)) : r1(v).toFixed(1); }
  function todayKey() { return R.dayKey(new Date()); }
  function todayMeals() {
    var k = todayKey();
    return state.meals.filter(function (m) { return m.date === k; });
  }
  function todayTotal() {
    return r1(todayMeals().reduce(function (s, m) { return s + (m.protein || 0); }, 0));
  }
  function remaining() { return Math.max(0, Math.round(state.profile.goal - todayTotal())); }
  function doseDays() { return state.profile ? R.daysSince(state.profile.doseDate) : null; }
  function drugLabel() {
    var d = state.profile && R.DRUGS[state.profile.drug];
    return d ? d.label : "";
  }
  function itemProtein(it) {
    var f = BY_NAME[it.name];
    return f ? r1(f.prot * it.grams * it.eaten / 100) : 0;
  }
  function roll(el, to, decimals) {
    var from = parseFloat(el.textContent) || 0;
    var t0 = performance.now(), dur = 500;
    function step(t) {
      var k = Math.min(1, (t - t0) / dur);
      var v = from + (to - from) * (1 - Math.pow(1 - k, 3));
      el.textContent = decimals ? fmt(v) : String(Math.round(v));
      if (k < 1) requestAnimationFrame(step);
      else el.textContent = decimals ? fmt(to) : String(Math.round(to));
    }
    requestAnimationFrame(step);
  }
  var toastTimer = null;
  function toast(msg) {
    var el = $("#toast");
    el.innerHTML = '<svg><use href="#i-check"/></svg>' + esc(msg);
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 1800);
  }
  function mealName(time) {
    var h = parseInt(time, 10);
    if (h < 5) return "야식";
    if (h < 11) return "아침";
    if (h < 16) return "점심";
    if (h < 21) return "저녁";
    return "야식";
  }

  /* ---------- 화면 전환 ---------- */
  var TITLES = { analyze: "식사 확인", symptom: "다음 끼니", result: "다음 끼니 추천", eye: "눈 변화 자가 확인", body: "몸 변화 사진 비교" };
  function show(name) {
    $$(".view").forEach(function (v) { v.classList.toggle("on", v.getAttribute("data-view") === name); });
    var sub = name !== "home" && name !== "onboard";
    $("#btn-back").hidden = !sub || (name === "onboard");
    $(".bar .logo").hidden = sub;
    $("#bar-title").textContent = TITLES[name] || "";
    $("#dose-chip").hidden = name !== "home";
    var body = $('.view[data-view="' + name + '"] .body');
    if (body) body.scrollTop = 0;
    setIntro(name);
  }

  /* ---------- PC 왼쪽 소개: 오른쪽 화면이 바뀌면 그 기능 설명으로 바꾼다 ---------- */
  var INTRO_OF = { onboard: "all", home: "all", analyze: "meal", symptom: "next", result: "next", eye: "eye", body: "body" };
  var INTRO = {
    all: null, // app.html에 적힌 처음 내용(전체 기능 소개)
    meal: {
      k: "식사 확인",
      h: "AI가 찾은 음식을<br>확인하고 고쳐요",
      lead: "AI는 사진에서 음식 이름과 담긴 양, 먹은 비율만 찾아요. 단백질은 AI가 짐작한 숫자가 아니라 식약처 식품영양성분 데이터 값으로 계산해서, 이름이나 양을 고치면 바로 다시 계산돼요.",
      steps: [["음식 찾기", "Claude가 사진 속 음식을 100가지 목록에서 골라요"], ["양과 비율 고치기", "틀린 이름이나 양은 눌러서 바꿔요"], ["저장하기", "오늘 남은 단백질에 바로 반영돼요"]],
      fine: "사진은 분석에만 쓰고 핏로그에는 저장하지 않아요."
    },
    next: {
      k: "다음 끼니 추천",
      h: "오늘 몸 상태에 맞춰<br>다음 끼니를 골라요",
      lead: "메스꺼운 날에는 기름지거나 매운 음식이 더 힘들어요. 핏로그는 오늘 남은 단백질과 투여 뒤 지난 날짜, 고른 증상을 함께 보고 먹기 편한 메뉴와 양으로 세 가지를 골라 드려요.",
      steps: [["오늘 몸 상태 고르기", "메스꺼움, 속쓰림, 변비 같은 증상을 하나 골라요"], ["남은 단백질 보기", "오늘 먹은 끼니를 빼고 남은 양을 계산해요"], ["세 가지 추천 받기", "증상에 맞게 부드러운 메뉴와 줄인 양으로 골라요"]],
      fine: "심한 복통, 멈추지 않는 구토, 한쪽 눈이 갑자기 흐려짐 같은 위험 증상을 고르면 추천 대신 진료 안내를 먼저 보여 드려요."
    },
    eye: {
      k: "눈 변화 자가 확인",
      h: "한쪽 눈씩<br>격자로 변화를 살펴요",
      lead: "세마글루타이드 계열 약에서 시신경에 피가 잘 통하지 않는 병(NAION)이 매우 드물게 보고돼, 유럽·미국 규제기관과 식약처가 주의 안내를 냈어요. 이 확인은 진단이 아니라 평소와 달라진 점을 날짜별로 남겨 진료 때 보여 주기 위한 기록이에요.",
      steps: [["한쪽 눈 가리기", "휴대폰을 30cm쯤 떨어뜨리고 가운데 점만 봐요"], ["이상한 칸 누르기", "끊기거나 비거나 휘어 보이는 칸을 표시해요"], ["지난번과 비교하기", "날짜별 기록으로 달라진 칸을 확인해요"]],
      fine: "시력 검사나 진단을 대신하지 않아요. 한쪽 눈이 갑자기 흐려지거나 일부가 안 보이면 기록을 기다리지 말고 오늘 안과 진료를 받아 주세요."
    },
    body: {
      k: "몸 변화 사진 비교",
      h: "같은 자리, 같은 자세로<br>처음과 지금을 비교해요",
      lead: "체중계 숫자는 물이나 식사에 따라 하루에도 오르내려서 변화가 잘 느껴지지 않아요. 같은 장소와 자세로 찍은 사진을 겹쳐 보면 숫자보다 먼저 달라진 모양이 보여요.",
      steps: [["부위 고르기", "배, 팔, 허벅지, 얼굴 중 하나를 골라요"], ["같은 자리에서 찍기", "장소, 자세, 옷이 같을수록 비교가 정확해요"], ["밀어서 비교하기", "처음과 지금을 겹쳐 놓고 좌우로 밀어 봐요"]],
      fine: "사진은 이 기기에만 저장하고 서버나 시트로 보내지 않아요. 사진이 없을 때 보이는 예시는 AI로 만든 이미지예요."
    }
  };
  var introNow = "all", introTimer = null;
  function introHtml(c) {
    return '<p class="eyebrow">' + c.k + "</p><h1>" + c.h + '</h1><p class="lead">' + c.lead + '</p><ol class="steps">' +
      c.steps.map(function (s, i) { return "<li><b>0" + (i + 1) + "</b><span><strong>" + s[0] + "</strong>" + s[1] + "</span></li>"; }).join("") +
      '</ol><p class="fine">' + c.fine + "</p>";
  }
  function setIntro(view) {
    var box = $("#intro-copy"), key = INTRO_OF[view] || "all";
    if (!box) return;
    if (INTRO.all === null) INTRO.all = box.innerHTML;
    if (key === introNow) return;
    introNow = key;
    var html = key === "all" ? INTRO.all : introHtml(INTRO[key]);
    clearTimeout(introTimer);
    // 휴대폰(왼쪽 소개가 안 보임)이거나 움직임 줄이기 설정이면 바로 바꾼다
    if (!box.offsetParent || (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) { box.innerHTML = html; return; }
    // 내용 길이가 달라도 왼쪽이 위아래로 튀지 않게 높이는 줄이지 않는다
    box.style.minHeight = Math.max(box.offsetHeight, parseFloat(box.style.minHeight) || 0) + "px";
    box.classList.add("out");
    introTimer = setTimeout(function () { box.innerHTML = html; box.classList.remove("out"); }, 200);
  }

  /* ---------- 온보딩 ---------- */
  var ob = { drug: "wegovy", dose: "" };
  function renderOnboard() {
    var p = state.profile;
    if (p) {
      $("#in-weight").value = p.weight;
      $("#in-dose-date").value = p.doseDate;
      ob.drug = p.drug;
      ob.dose = p.dose;
      $("#goal-val").textContent = p.goal;
      goalTouched = true;
    } else {
      $("#in-dose-date").value = todayKey();
    }
    $("#in-dose-date").max = todayKey();
    $("#drug-chips").innerHTML = Object.keys(R.DRUGS).map(function (k) {
      return '<button type="button" class="chip' + (k === ob.drug ? " on" : "") + '" data-drug="' + k + '">' + R.DRUGS[k].label + "</button>";
    }).join("");
    renderDoses();
    validateOnboard();
  }
  function renderDoses() {
    var doses = R.DRUGS[ob.drug].doses;
    $("#dose-field").hidden = !doses.length;
    if (doses.indexOf(ob.dose) < 0) ob.dose = doses[0] || "";
    $("#dose-chips").innerHTML = doses.map(function (d) {
      return '<button type="button" class="chip' + (d === ob.dose ? " on" : "") + '" data-dose="' + d + '">' + d + "</button>";
    }).join("");
  }
  function validateOnboard() {
    var w = parseFloat($("#in-weight").value);
    var date = $("#in-dose-date").value;
    var dd = R.daysSince(date);
    if (!goalTouched) $("#goal-val").textContent = w > 0 ? R.goalFromWeight(w) : 0;
    var ok = w >= 30 && w <= 250 && dd !== null && dd >= 0 && dd <= 365 && parseInt($("#goal-val").textContent, 10) > 0;
    $("#btn-start").disabled = !ok;
  }
  function bindOnboard() {
    $("#in-weight").addEventListener("input", validateOnboard);
    $("#in-dose-date").addEventListener("input", validateOnboard);
    $("#drug-chips").addEventListener("click", function (e) {
      var b = e.target.closest("[data-drug]");
      if (!b) return;
      ob.drug = b.getAttribute("data-drug");
      $$("#drug-chips .chip").forEach(function (c) { c.classList.toggle("on", c === b); });
      renderDoses();
    });
    $("#dose-chips").addEventListener("click", function (e) {
      var b = e.target.closest("[data-dose]");
      if (!b) return;
      ob.dose = b.getAttribute("data-dose");
      $$("#dose-chips .chip").forEach(function (c) { c.classList.toggle("on", c === b); });
    });
    $$("[data-goal]").forEach(function (b) {
      b.addEventListener("click", function () {
        var v = Math.max(20, Math.min(250, (parseInt($("#goal-val").textContent, 10) || 0) + parseInt(b.getAttribute("data-goal"), 10)));
        $("#goal-val").textContent = v;
        goalTouched = true;
        validateOnboard();
      });
    });
    $("#btn-start").addEventListener("click", function () {
      state.profile = {
        weight: r1(parseFloat($("#in-weight").value)),
        doseDate: $("#in-dose-date").value,
        drug: ob.drug,
        dose: ob.dose,
        goal: parseInt($("#goal-val").textContent, 10)
      };
      save();
      logRow("users", {
        weight: state.profile.weight, dose_date: state.profile.doseDate, drug: state.profile.drug,
        dose: state.profile.dose, goal_g: state.profile.goal, utm: utm, device: device
      });
      track("onboard_done", state.profile.goal);
      goHome();
    });
  }

  /* ---------- 오늘 ---------- */
  function goHome() {
    show("home");
    renderHome();
  }
  function renderHome() {
    var p = state.profile;
    var now = new Date();
    $("#today-label").textContent = (now.getMonth() + 1) + "월 " + now.getDate() + "일 " + DAYS[now.getDay()] + "요일";
    var d = doseDays();
    var chip = (p.drug !== "other" ? drugLabel() + " " + p.dose + " · " : "") + (d === 0 ? "투여한 날" : "투여 " + d + "일째");
    $("#dose-chip").textContent = chip;

    var total = todayTotal();
    roll($("#today-prot"), total, false);
    $("#today-goal").textContent = p.goal;
    $("#today-bar").style.width = Math.min(100, total / p.goal * 100) + "%";
    var left = remaining();
    $("#today-left").textContent = left > 0 ? left + "g 남았어요" : "오늘 목표를 채웠어요";
    $("#next-sub").textContent = left > 0 ? "남은 " + left + "g을 몸 상태에 맞춰 골라 드려요" : "오늘 목표는 채웠어요. 몸 상태만 확인해도 돼요";
    $("#eye-sub").textContent = eyeSub();
    updateBodySub();

    var meals = todayMeals();
    $("#meal-list").innerHTML = meals.length ? meals.map(function (m) {
      var names = m.items.map(function (it) { return it.name === "기타" ? it.label || "기타" : it.name; }).join(", ");
      return '<div class="row"><div class="main"><div class="name">' + mealName(m.time) + " " + esc(m.time) +
        '</div><div class="meta">' + esc(names) + '</div></div><span class="val">' + fmt(m.protein) +
        'g</span><button class="del" data-del="' + esc(m.id) + '" aria-label="이 식사 지우기"><svg><use href="#i-close"/></svg></button></div>';
    }).join("") : '<div class="empty' + (showSamples() ? " short" : "") + '"><svg><use href="#i-bowl"/></svg><strong>아직 기록한 식사가 없어요</strong><p>식사 사진을 올리면 단백질을 계산해 드려요</p></div>' +
      (showSamples() ? sampleStrip() : "");
    renderChart();
  }
  function renderChart() {
    if (!window.Chart) return;
    var labels = [], data = [], colors = [];
    for (var i = 6; i >= 0; i--) {
      var d = new Date(Date.now() - i * 86400000);
      var k = R.dayKey(d);
      labels.push(i === 0 ? "오늘" : DAYS[d.getDay()]);
      data.push(r1(state.meals.filter(function (m) { return m.date === k; }).reduce(function (s, m) { return s + m.protein; }, 0)));
      colors.push(i === 0 ? "#0f8a6c" : "#cfd5db");
    }
    var goal = state.profile.goal;
    var goalLine = labels.map(function () { return goal; });
    if (chart) {
      chart.data.labels = labels;
      chart.data.datasets[0].data = data;
      chart.data.datasets[0].backgroundColor = colors;
      chart.data.datasets[1].data = goalLine;
      chart.update();
      return;
    }
    chart = new Chart($("#week-chart"), {
      data: {
        labels: labels,
        datasets: [
          { type: "bar", data: data, backgroundColor: colors, borderRadius: 6, maxBarThickness: 26, order: 2 },
          { type: "line", data: goalLine, borderColor: "#8b95a1", borderDash: [4, 4], borderWidth: 1.5, pointRadius: 0, order: 1 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 400 },
        plugins: { legend: { display: false }, tooltip: { callbacks: { label: function (c) { return c.datasetIndex ? "목표 " + c.raw + "g" : c.raw + "g"; } } } },
        scales: {
          x: { grid: { display: false }, border: { display: false }, ticks: { color: "#8b95a1", font: { family: "Pretendard", size: 12 } } },
          y: { beginAtZero: true, suggestedMax: goal * 1.15, grid: { color: "#f2f4f6" }, border: { display: false },
               ticks: { color: "#b0b8c1", maxTicksLimit: 4, font: { family: "Pretendard", size: 11 } } }
        }
      }
    });
  }
  function bindHome() {
    $("#btn-photo").addEventListener("click", function () { $("#photo-input").click(); });
    $("#photo-input").addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      track("photo_pick");
      startAnalyze(file);
    });
    $("#btn-manual").addEventListener("click", function () { startManual(); });
    $("#btn-next").addEventListener("click", function () { openSymptom(); });
    $("#meal-list").addEventListener("click", function (e) {
      var s = e.target.closest("[data-sample]");
      if (s) { startSample(s.getAttribute("data-sample"), "home"); return; }
      var b = e.target.closest("[data-del]");
      if (!b || !window.confirm("이 식사 기록을 지울까요?")) return;
      var id = b.getAttribute("data-del");
      state.meals = state.meals.filter(function (m) { return m.id !== id; });
      save();
      renderHome();
    });
    $("#btn-reset").addEventListener("click", function () {
      show("onboard");
      renderOnboard();
    });
    $("#btn-back").addEventListener("click", function () {
      clearReveal();
      if (state.profile) goHome();
      else show("onboard");
    });
    $("#btn-home").addEventListener("click", goHome);
  }

  /* ---------- 사진 분석 ---------- */
  function setStep(n) {
    $$("#an-steps li").forEach(function (li) {
      var i = parseInt(li.getAttribute("data-step"), 10);
      li.classList.toggle("on", i === n);
      li.classList.toggle("done", i < n);
    });
  }
  function canSave() {
    if (draft.source === "sample") return true;   // 예시에서는 저장 대신 '내 사진 올리기'
    return draft.items.some(function (it) { return BY_NAME[it.name]; });
  }
  function anState(which) {
    $("#an-loading").hidden = which !== "loading";
    $("#an-error").hidden = which !== "error";
    $("#an-result").hidden = which !== "result";
    $("#btn-save").disabled = which !== "result" || !canSave();
  }
  function setSampleUi(s) {
    $("#btn-save").textContent = s ? (state.profile ? "내 식사 사진 올리기" : "나도 해 보기") : "기록하기";
    $("#btn-sample-next").hidden = !s;
    $("#an-dock").classList.toggle("two", !!s);
    $("#photo-badge").hidden = !s;
    $("#an-credit").hidden = !(s && s.credit);
    if (s && s.credit) {
      $("#an-credit").innerHTML = s.page ? '<a href="' + esc(s.page) + '" target="_blank" rel="noopener">' + esc(s.credit) + "</a>" : esc(s.credit);
    }
    if (!s) {
      clearReveal();
      $("#an-demo").hidden = true;
    }
  }

  /* ---------- 예시 사진 (B그룹) ---------- */
  function showSamples() { return AB === "B" && state.meals.length === 0; }
  function sampleButtons() {
    return SAMPLES.map(function (s) {
      return '<button type="button" class="sample" data-sample="' + s.id + '"><img src="' + s.src + '" alt="' + esc(s.title) +
        ' 예시 사진" loading="lazy"><span>' + esc(s.title) + "</span></button>";
    }).join("");
  }
  function sampleStrip() {
    return '<div class="samples"><p class="samples-head">지금 먹을 게 없다면 예시 사진으로 먼저 해 보세요</p><div class="sample-row">' +
      sampleButtons() + "</div></div>";
  }
  // 예시는 미리 계산한 결과지만, 실제 분석과 같은 순서(사진 훑기 → 단계 → 음식이 하나씩 → 숫자)로 보여 준다
  var CALM = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var revealTimers = [];
  function later(fn, ms) { revealTimers.push(setTimeout(fn, CALM ? 0 : ms)); }
  function clearReveal() {
    revealTimers.forEach(clearTimeout);
    revealTimers = [];
    $("#photo-box").classList.remove("scanning");
  }
  function startSample(id, from) {
    var s = SAMPLES.filter(function (x) { return x.id === id; })[0];
    if (!s) return;
    clearReveal();
    if (draft && draft.photoUrl) URL.revokeObjectURL(draft.photoUrl);
    draft = {
      source: "sample", sample: s.id, from: from || "home", photoUrl: null, edited: false, ms: null,
      items: s.items.map(function (it) { return { name: it.name, label: it.label, grams: it.grams, eaten: it.eaten }; })
    };
    $("#photo-img").src = s.src;
    $("#photo-box").hidden = false;
    $("#an-steps").hidden = false;
    $("#an-title").textContent = "예시 식사 단백질";
    $("#an-desc").textContent = "예시 사진으로 분석 과정을 보여 드려요.";
    setSampleUi(s);
    show("analyze");
    track("sample_view", s.id + "@" + draft.from);

    $("#an-total").textContent = "0";
    anState("loading");
    setStep(0);
    $("#photo-box").classList.add("scanning");
    later(function () { setStep(1); }, 550);
    later(function () { setStep(2); }, 1150);
    later(function () {
      $("#photo-box").classList.remove("scanning");
      setStep(3);
      $("#an-desc").textContent = "미리 계산해 둔 예시예요. 양이나 먹은 비율을 바꿔 보세요. 내 식사 사진을 올리면 AI가 음식을 찾아 같은 방식으로 계산해요.";
      renderDraft(true);
      anState("result");
    }, 1700);
  }
  function nextSample() {
    var i = SAMPLES.map(function (x) { return x.id; }).indexOf(draft && draft.sample);
    startSample(SAMPLES[(i + 1) % SAMPLES.length].id, draft ? draft.from : "home");
  }
  // 예시 결과 아래: 이 식사 뒤 남은 단백질과 다음 끼니 추천 (두 번째 코어 기능 미리 보기)
  function renderDemoRec(total, delay) {
    var box = $("#an-demo");
    if (!draft || draft.source !== "sample" || !FOODS.length) { box.hidden = true; return; }
    var p = state.profile;
    var goal = p ? p.goal : 80;
    var d = p ? doseDays() : 2;
    var left = Math.max(0, Math.round(goal - total));
    var pct = Math.min(100, Math.round(total / goal * 100));
    var res = R.recommend(FOODS, {
      remaining: left, symptom: "nausea", daysSinceDose: d,
      eatenToday: draft.items.map(function (it) { return it.name; })
    });
    var html = '<div class="card demo-rec' + (delay != null ? " pop" : "") + '"' + (delay != null ? ' style="animation-delay:' + delay + 'ms"' : "") + ">" +
      '<span class="k">다음 끼니 추천 · 예시</span>' +
      '<p class="demo-assume">' + (p ? "내 목표 " : "하루 목표 ") + goal + "g · 투여 " + d + "일째 · 메스꺼운 날이라면</p>" +
      '<div class="demo-meter"><i style="width:' + (delay != null ? 0 : pct) + '%" data-w="' + pct + '"></i></div>' +
      '<p class="demo-left">이 식사로 목표의 <b>' + pct + "%</b>를 채우고, <b>" + left + "g</b>이 남아요</p>";
    if (res.done) {
      html += '<p class="demo-left">이 식사로 오늘 목표를 채웠어요</p>';
    } else {
      html += res.items.map(function (it) {
        return '<div class="demo-item"><div><span class="nm">' + esc(it.food.name) + "</span> <em>" + it.grams + "g</em>" +
          (it.reasons.length ? '<div class="tags">' + it.reasons.slice(0, 2).map(function (t) { return '<span class="tag">' + esc(t) + "</span>"; }).join("") + "</div>" : "") +
          '</div><span class="pv">' + fmt(it.protein) + "g</span></div>";
      }).join("");
    }
    box.innerHTML = html + "</div>";
    box.hidden = false;
    if (delay != null) later(function () { var bar = box.querySelector(".demo-meter i"); if (bar) bar.style.width = bar.getAttribute("data-w") + "%"; }, delay + 250);
  }

  function startAnalyze(file) {
    if (draft && draft.photoUrl) URL.revokeObjectURL(draft.photoUrl);
    draft = { source: "photo", items: [], photoUrl: URL.createObjectURL(file), file: file, edited: false, ms: null };
    setSampleUi(null);
    $("#photo-img").src = draft.photoUrl;
    $("#photo-box").hidden = false;
    $("#an-steps").hidden = false;
    $("#an-title").textContent = "이 식사 단백질";
    $("#an-desc").textContent = "AI가 찾은 음식이에요. 틀린 이름이나 양은 눌러서 고쳐 주세요.";
    show("analyze");
    runAnalyze();
  }
  function runAnalyze() {
    anState("loading");
    setStep(0);
    var t0 = Date.now();
    resizeImage(draft.file, CFG.PHOTO_MAX_PX || 1024).then(function (b64) {
      setStep(1);
      if (MOCK) return mockAnalyze();
      return post({ action: "analyze", id: uid, image: b64, mime: "image/jpeg" }, CFG.ANALYZE_TIMEOUT_MS || 45000);
    }).then(function (res) {
      if (!res || !res.ok) throw new Error((res && res.error) || "unknown");
      setStep(2);
      if (!res.is_food || !res.items.length) throw new Error("not_food");
      draft.ms = Date.now() - t0;
      draft.items = res.items.map(function (it) {
        return { name: it.name, label: it.label, grams: Math.max(10, Math.round(it.grams || 0)), eaten: it.eaten === undefined ? 1 : it.eaten };
      });
      track("analyze_ok", draft.ms);
      setTimeout(function () { setStep(3); renderDraft(); anState("result"); }, 250);
    }).catch(function (err) {
      var code = String(err && err.message || err);
      track("analyze_fail", code);
      var msgs = {
        not_food: ["음식을 찾지 못했어요", "음식이 잘 보이게 다시 찍거나, 직접 골라 주세요."],
        no_key: ["AI 분석을 아직 쓸 수 없어요", "음식을 직접 골라도 단백질은 똑같이 계산돼요."],
        rate_limited: ["잠시 뒤 다시 시도해 주세요", "짧은 시간에 분석을 많이 요청했어요. 직접 고르기는 바로 쓸 수 있어요."],
        timeout: ["분석이 오래 걸려 멈췄어요", "연결 상태를 확인하고 다시 시도해 주세요."],
        network: ["서버에 연결하지 못했어요", "인터넷 연결을 확인하고 다시 시도하거나, 음식을 직접 골라 주세요."],
        decode: ["사진을 읽지 못했어요", "다른 사진을 고르거나, 직접 골라 주세요."]
      };
      var m = msgs[code] || ["사진을 분석하지 못했어요", "잠시 뒤 다시 시도하거나, 음식을 직접 골라 주세요."];
      $("#an-error-title").textContent = m[0];
      $("#an-error-msg").textContent = m[1];
      $("#an-error-code").textContent = "오류 코드: " + code;
      $("#btn-retry").hidden = code === "no_key" || code === "not_food";
      anState("error");
    });
  }
  // 사진을 maxPx 안으로 줄인 canvas. 큰 카메라 사진(1200만 화소 등)은 decode()로 화면을 멈추지 않고 푼 뒤 줄인다.
  function photoCanvas(file, maxPx) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image(), settled = false;
      var done = function () {
        if (settled) return;
        settled = true;
        var s = Math.min(1, maxPx / Math.max(img.naturalWidth, img.naturalHeight));
        var c = document.createElement("canvas");
        c.width = Math.max(1, Math.round(img.naturalWidth * s));
        c.height = Math.max(1, Math.round(img.naturalHeight * s));
        var g = c.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        img.src = "";
        resolve(c);
      };
      var fail = function () {
        if (settled) return;
        settled = true;
        URL.revokeObjectURL(url);
        reject(new Error("decode"));
      };
      img.onerror = fail;
      img.onload = function () { if (!img.decode) done(); };
      img.decoding = "async";
      img.src = url;
      if (img.decode) img.decode().then(done, function () { if (img.complete && img.naturalWidth) done(); else img.onload = done; });
    });
  }
  function canvasBlob(c, q) {
    return new Promise(function (resolve, reject) {
      c.toBlob(function (b) { if (b) resolve(b); else reject(new Error("encode")); }, "image/jpeg", q);
    });
  }
  // 사진 줄이기는 먼저 worker(화면 스레드 밖)에서 하고, worker를 못 쓰는 브라우저에서만 화면 스레드에서 한다
  var photoWorker = null, photoWorkerBroken = false, photoJobs = {}, photoSeq = 0;
  function workerShrink(file, sizes) {
    if (photoWorkerBroken || !window.Worker || !window.OffscreenCanvas || !window.createImageBitmap) return Promise.reject(new Error("no_worker"));
    if (!photoWorker) {
      try { photoWorker = new Worker("js/photo-worker.js"); } catch (e) { photoWorkerBroken = true; return Promise.reject(e); }
      photoWorker.onmessage = function (e) {
        var j = photoJobs[e.data.id];
        if (!j) return;
        delete photoJobs[e.data.id];
        if (e.data.ok) j.resolve(e.data.blobs); else j.reject(new Error(e.data.error));
      };
      photoWorker.onerror = function () {
        photoWorkerBroken = true;
        Object.keys(photoJobs).forEach(function (k) { photoJobs[k].reject(new Error("worker")); delete photoJobs[k]; });
      };
    }
    return new Promise(function (resolve, reject) {
      var id = ++photoSeq;
      photoJobs[id] = { resolve: resolve, reject: reject };
      photoWorker.postMessage({ id: id, file: file, sizes: sizes });
      setTimeout(function () { if (photoJobs[id]) { delete photoJobs[id]; reject(new Error("worker_timeout")); } }, 15000);
    });
  }
  // sizes: [{ max, q }] 큰 것부터. 결과는 같은 순서의 JPEG blob 목록.
  function shrinkBlobs(file, sizes) {
    return workerShrink(file, sizes).catch(function () {
      return photoCanvas(file, sizes[0].max).then(function (c) {
        return Promise.all(sizes.map(function (z, i) {
          if (i === 0) return canvasBlob(c, z.q);
          var s = Math.min(1, z.max / Math.max(c.width, c.height)), t = document.createElement("canvas");
          t.width = Math.max(1, Math.round(c.width * s));
          t.height = Math.max(1, Math.round(c.height * s));
          var g = t.getContext("2d");
          g.imageSmoothingQuality = "high";
          g.drawImage(c, 0, 0, t.width, t.height);
          return canvasBlob(t, z.q);
        }));
      });
    });
  }
  function resizeImage(file, maxPx) {
    return shrinkBlobs(file, [{ max: maxPx, q: 0.8 }]).then(function (b) { return b[0]; }).then(function (b) {
      return new Promise(function (resolve, reject) {
        var fr = new FileReader();
        fr.onload = function () { resolve(String(fr.result).split(",")[1]); };
        fr.onerror = function () { reject(new Error("decode")); };
        fr.readAsDataURL(b);
      });
    });
  }
  function mockAnalyze() {
    return new Promise(function (resolve) {
      setTimeout(function () {
        resolve({ ok: true, is_food: true, ms: 1400, items: [
          { name: "잡곡밥", label: "잡곡밥", grams: 180, eaten: 1 },
          { name: "고등어구이", label: "고등어 구이", grams: 110, eaten: 1 },
          { name: "시금치나물", label: "시금치 무침", grams: 60, eaten: 1 },
          { name: "두부 된장국", label: "된장국", grams: 250, eaten: 0.5 }
        ] });
      }, 1400);
    });
  }
  function startManual(keepPhoto) {
    setSampleUi(null);
    if (!keepPhoto) {
      if (draft && draft.photoUrl) URL.revokeObjectURL(draft.photoUrl);
      draft = { source: "manual", items: [], photoUrl: null, edited: true, ms: null };
      $("#photo-box").hidden = true;
    } else {
      draft.source = "photo_manual";
      draft.edited = true;
    }
    $("#an-steps").hidden = true;
    $("#an-title").textContent = "직접 고른 식사 단백질";
    $("#an-desc").textContent = "먹은 음식을 고르고 양을 맞춰 주세요.";
    show("analyze");
    renderDraft();
    anState("result");
    track("manual_open");
    openSheet(addFood);
  }
  function addFood(f) {
    draft.items.push({ name: f.name, label: "", grams: f.serving_g, eaten: 1, added: true });
    draft.edited = true;
    renderDraft();
    anState("result");
  }
  function renderDraft(reveal) {
    var total = 0;
    var list = $("#an-items");
    list.classList.toggle("reveal", !!reveal);
    list.innerHTML = draft.items.length ? draft.items.map(function (it, i) {
      var f = BY_NAME[it.name];
      var p = itemProtein(it);
      total += p;
      var seg = EATEN.map(function (e) {
        var on = Math.abs(e.v - it.eaten) < 0.13;
        return '<button type="button" data-eat="' + e.v + '"' + (on ? ' class="on"' : "") + ">" + e.t + "</button>";
      }).join("");
      return '<div class="item" data-i="' + i + '"' + (reveal ? ' style="animation-delay:' + (i * 140) + 'ms"' : "") + ">" +
        '<div class="item-top"><button type="button" class="item-name' + (f ? "" : " unknown") + '" data-act="rename">' +
        esc(f ? it.name : "음식 고르기") + '</button><span class="val"><span class="num">' + (reveal ? "0" : fmt(p)) + "</span>g</span>" +
        '<button type="button" class="del" data-act="remove" aria-label="빼기"><svg><use href="#i-close"/></svg></button></div>' +
        (it.label ? '<div class="item-label">사진 속: ' + esc(it.label) + (f ? "" : " · 목록에 없어 직접 골라 주세요") + "</div>" : "") +
        '<div class="item-ctrl"><span class="qty"><button type="button" data-act="minus" aria-label="10g 줄이기"><svg><use href="#i-minus"/></svg></button>' +
        '<input type="number" inputmode="numeric" min="0" max="2000" value="' + it.grams + '" data-act="grams" aria-label="담긴 양(g)"><em>g</em>' +
        '<button type="button" data-act="plus" aria-label="10g 늘리기"><svg><use href="#i-plus"/></svg></button></span>' +
        '<span class="seg" role="group" aria-label="먹은 비율">' + seg + "</span></div></div>";
    }).join("") : '<div class="empty"><svg><use href="#i-bowl"/></svg><strong>고른 음식이 없어요</strong><p>아래에서 음식을 추가해 주세요</p></div>';
    if (reveal) {
      // 음식이 하나씩 나타나며 숫자가 0에서 올라가고, 마지막에 합계와 추천 카드가 따라 나온다
      $$("#an-items .item").forEach(function (row, i) {
        var it = draft.items[i];
        later(function () { roll(row.querySelector(".num"), itemProtein(it), true); }, i * 140 + 120);
      });
      var after = draft.items.length * 140 + 200;
      later(function () {
        roll($("#an-total"), r1(total), true);
        var b = $("#an-title").parentNode.querySelector(".brand");
        if (b) { b.classList.remove("pop"); void b.offsetWidth; b.classList.add("pop"); }
      }, after);
      later(function () { list.classList.remove("reveal"); }, after + 700);
      renderDemoRec(r1(total), after + 350);
    } else {
      roll($("#an-total"), r1(total), true);
      renderDemoRec(r1(total), null);
    }
    $("#btn-save").disabled = !canSave();
  }
  function bindAnalyze() {
    $("#an-items").addEventListener("click", function (e) {
      var row = e.target.closest(".item");
      if (!row) return;
      var i = parseInt(row.getAttribute("data-i"), 10);
      var it = draft.items[i];
      var b = e.target.closest("[data-act],[data-eat]");
      if (!b) return;
      var act = b.getAttribute("data-act");
      if (b.hasAttribute("data-eat")) { it.eaten = parseFloat(b.getAttribute("data-eat")); }
      else if (act === "minus") { it.grams = Math.max(0, it.grams - 10); }
      else if (act === "plus") { it.grams = Math.min(2000, it.grams + 10); }
      else if (act === "remove") { draft.items.splice(i, 1); }
      else if (act === "rename") {
        openSheet(function (f) {
          if (!BY_NAME[it.name]) it.grams = it.grams || f.serving_g;
          it.name = f.name;
          draft.edited = true;
          renderDraft();
        }, "음식 바꾸기");
        return;
      } else { return; }
      draft.edited = true;
      renderDraft();
    });
    $("#an-items").addEventListener("change", function (e) {
      if (e.target.getAttribute("data-act") !== "grams") return;
      var i = parseInt(e.target.closest(".item").getAttribute("data-i"), 10);
      draft.items[i].grams = Math.max(0, Math.min(2000, Math.round(parseFloat(e.target.value) || 0)));
      draft.edited = true;
      renderDraft();
    });
    $("#btn-add-food").addEventListener("click", function () { openSheet(addFood); });
    $("#btn-sample-next").addEventListener("click", nextSample);
    $("#btn-retry").addEventListener("click", runAnalyze);
    $("#btn-to-manual").addEventListener("click", function () { startManual(true); });
    $("#btn-save").addEventListener("click", function () {
      if (draft && draft.source === "sample") {
        track("sample_cta", draft.sample + "@" + draft.from);
        if (!state.profile) {   // 시작 화면에서 본 예시 → 입력 화면으로
          clearReveal();
          show("onboard");
          return;
        }
        $("#photo-input").click();
        return;
      }
      saveMeal();
    });
  }
  function saveMeal() {
    var items = draft.items.filter(function (it) { return BY_NAME[it.name] && it.grams > 0; }).map(function (it) {
      return { name: it.name, label: it.label || "", grams: it.grams, eaten: it.eaten, protein: itemProtein(it) };
    });
    if (!items.length) return;
    var protein = r1(items.reduce(function (s, it) { return s + it.protein; }, 0));
    var kcal = Math.round(items.reduce(function (s, it) { var f = BY_NAME[it.name]; return s + f.kcal * it.grams * it.eaten / 100; }, 0));
    var now = new Date();
    var time = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
    state.meals.push({ id: Date.now().toString(36), date: todayKey(), time: time, source: draft.source, items: items, protein: protein });
    save();
    logRow("meals", {
      source: draft.source,
      items: items.map(function (it) { return { n: it.name, g: it.grams, e: it.eaten, p: it.protein }; }),
      protein_g: protein, kcal: kcal, ai_ms: draft.ms || "", edited: draft.edited ? 1 : 0
    });
    track("meal_saved", protein);
    if (draft.photoUrl) URL.revokeObjectURL(draft.photoUrl);
    draft = null;
    goHome();
    toast("기록했어요 · 단백질 " + fmt(protein) + "g");
  }

  /* ---------- 음식 고르기 시트 ---------- */
  function openSheet(cb, title) {
    sheetCb = cb;
    sheetCat = "all";
    $("#sheet-title").textContent = title || "음식 고르기";
    $("#sheet-q").value = "";
    $("#sheet-cats").innerHTML = CATS.map(function (c) {
      return '<button type="button" class="chip' + (c.id === "all" ? " on" : "") + '" data-cat="' + c.id + '">' + c.label + "</button>";
    }).join("");
    renderSheet();
    $("#sheet").hidden = false;
    if (device === "desktop") setTimeout(function () { $("#sheet-q").focus(); }, 60);
  }
  function closeSheet() { $("#sheet").hidden = true; sheetCb = null; }
  function renderSheet() {
    var q = $("#sheet-q").value.trim();
    var list;
    if (q) {
      list = fuse ? fuse.search(q, { limit: 30 }).map(function (r) { return r.item; })
        : FOODS.filter(function (f) { return (f.name + "," + f.aliases).indexOf(q) >= 0; });
    } else {
      list = FOODS.filter(function (f) { return sheetCat === "all" || f.cat === sheetCat; });
    }
    $("#sheet-cats").hidden = !!q;
    if (!list.length) {
      var sug = ["닭가슴살", "두부", "달걀찜", "그릭요거트", "쌀밥"];
      $("#sheet-list").innerHTML = '<div class="no-result"><strong>검색 결과가 없어요</strong><p>이런 이름은 어때요?</p><div class="chips">' +
        sug.map(function (s) { return '<button type="button" class="chip" data-sug="' + s + '">' + s + "</button>"; }).join("") + "</div></div>";
      return;
    }
    $("#sheet-list").innerHTML = list.map(function (f) {
      return '<button type="button" class="pick" data-name="' + esc(f.name) + '"><strong>' + esc(f.name) +
        "</strong><span>100g당 단백질 " + fmt(f.prot) + "g</span></button>";
    }).join("");
  }
  function bindSheet() {
    $("#sheet-q").addEventListener("input", renderSheet);
    $("#sheet-cats").addEventListener("click", function (e) {
      var b = e.target.closest("[data-cat]");
      if (!b) return;
      sheetCat = b.getAttribute("data-cat");
      $$("#sheet-cats .chip").forEach(function (c) { c.classList.toggle("on", c === b); });
      renderSheet();
    });
    $("#sheet-list").addEventListener("click", function (e) {
      var s = e.target.closest("[data-sug]");
      if (s) { $("#sheet-q").value = s.getAttribute("data-sug"); renderSheet(); return; }
      var b = e.target.closest("[data-name]");
      if (!b) return;
      var f = BY_NAME[b.getAttribute("data-name")];
      var cb = sheetCb;
      closeSheet();
      if (f && cb) cb(f);
    });
    $("#sheet-close").addEventListener("click", closeSheet);
    $("#sheet").addEventListener("click", function (e) { if (e.target === this) closeSheet(); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !$("#sheet").hidden) closeSheet(); });
  }

  /* ---------- 몸 상태 ---------- */
  function openSymptom() {
    symSel = "none";
    var d = doseDays();
    $("#sym-desc").textContent = "남은 단백질 " + remaining() + "g · " + (state.profile.drug !== "other" ? drugLabel() + " " : "") +
      (d === 0 ? "투여한 날" : "투여 " + d + "일째");
    $("#sym-chips").innerHTML = R.SYMPTOMS.map(function (s) {
      return '<button type="button" class="chip' + (s.id === symSel ? " on" : "") + '" data-sym="' + s.id + '">' + s.label + "</button>";
    }).join("");
    $("#flag-list").innerHTML = R.RED_FLAGS.map(function (f) {
      return '<button type="button" class="flag" data-flag="' + f.id + '"><i></i>' + esc(f.label) + "</button>";
    }).join("");
    show("symptom");
  }
  /* ---------- 눈 변화 자가 확인 (암슬러 격자 방식) ----------
   * 한쪽 눈씩 가리고 가운데 점을 보며 비거나 흐리거나 휘어 보이는 칸을 표시한다.
   * 진단이 아니라 변화를 알아차리기 위한 기록이다. 격자는 이 기기에만 저장하고, 시트에는 표시한 칸 수만 남긴다.
   * 근거와 한계: README 9장 (휴대폰 격자 검사는 GLP-1 관련 시신경 이상 발견 정확도가 검증되지 않았다) */
  var EYE_N = 10;           // 누르는 칸은 10x10 (선은 20x20)
  var eye = null;
  function eyeDate(d) { var p = d.split("-"); return parseInt(p[1], 10) + "월 " + parseInt(p[2], 10) + "일"; }
  function eyeSub() {
    var list = state.eyeChecks;
    if (!list.length) return "한쪽 눈씩 격자를 보고 1분이면 끝나요";
    var last = list[list.length - 1], d = R.daysSince(last.date), n = last.L.length + last.R.length;
    return (d === 0 ? "오늘" : d + "일 전") + " 확인 · " + (n ? "표시한 칸 " + n + "개" : "고르게 보였어요") + (d >= 7 ? " · 다시 확인할 때예요" : "");
  }
  function miniGrid(m) {
    var html = "";
    for (var i = 0; i < EYE_N * EYE_N; i++) html += "<i" + (m.indexOf(i) >= 0 ? ' class="on"' : "") + "></i>";
    return '<div class="mini-grid" aria-hidden="true">' + html + "</div>";
  }
  function diffText(d) { return d === 0 ? "같음" : d > 0 ? d + "칸 늘어남" : (-d) + "칸 줄어듦"; }
  function openEye(from) {
    eye = { step: 0, marks: [[], []] };
    show("eye");
    renderEye();
    track("eye_open", from || "home");
  }
  function renderEye() {
    var done = eye.step >= 2;
    $("#eye-test").hidden = done;
    $("#eye-result").hidden = !done;
    if (!done) {
      var side = eye.step === 0 ? "왼쪽" : "오른쪽", cover = eye.step === 0 ? "오른쪽" : "왼쪽";
      $("#eye-step").textContent = (eye.step + 1) + " / 2";
      $("#eye-title").textContent = side + " 눈";
      $("#eye-desc").textContent = "휴대폰을 30cm쯤 떨어뜨리고, 평소 쓰는 안경은 쓴 채로 " + cover +
        " 눈을 손바닥으로 가려 주세요. 가운데 점만 바라보면서 선이 끊기거나 비거나 휘어 보이는 칸을 눌러 표시해요.";
      var m = eye.marks[eye.step], cells = "";
      for (var i = 0; i < EYE_N * EYE_N; i++) {
        cells += '<button type="button" class="eye-cell' + (m.indexOf(i) >= 0 ? " on" : "") + '" data-cell="' + i +
          '" aria-label="' + (Math.floor(i / EYE_N) + 1) + "행 " + (i % EYE_N + 1) + '열"></button>';
      }
      $("#amsler").innerHTML = cells + '<i class="dot" aria-hidden="true"></i>';
      $("#eye-history").innerHTML = "";
    } else {
      renderEyeResult();
      renderEyeHistory();
    }
    updateEyeCount();
    var body = $('.view[data-view="eye"] .body');
    if (body) body.scrollTop = 0;
  }
  function updateEyeCount() {
    if (eye.step >= 2) { $("#btn-eye-next").textContent = state.profile ? "오늘 화면으로" : "처음 화면으로"; return; }
    var n = eye.marks[eye.step].length;
    $("#eye-count").textContent = n ? "표시한 칸 " + n + "개" : "표시한 칸 없음";
    $("#btn-eye-next").textContent = n ? "표시한 " + n + "칸으로 " + (eye.step === 0 ? "다음 눈" : "결과 보기") : "다 고르게 보여요";
  }
  function saveEye() {
    var num = function (a, b) { return a - b; };
    var rec = { date: todayKey(), L: eye.marks[0].slice().sort(num), R: eye.marks[1].slice().sort(num) };
    state.eyeChecks.push(rec);
    if (state.eyeChecks.length > 20) state.eyeChecks = state.eyeChecks.slice(-20);
    save();
    track("eye_check", "L" + rec.L.length + "R" + rec.R.length);
  }
  function renderEyeResult() {
    var list = state.eyeChecks, cur = list[list.length - 1], prev = list.length > 1 ? list[list.length - 2] : null;
    var html;
    if (cur.L.length + cur.R.length) {
      html = '<div class="card stop"><svg class="stop-ic"><use href="#i-alert"/></svg><h2>표시한 칸이 있어요</h2>' +
        "<p>왼쪽 눈 " + cur.L.length + "칸, 오른쪽 눈 " + cur.R.length + "칸이 비거나 흐리거나 휘어 보였어요. " +
        "격자가 이렇게 보이는 건 여러 눈 질환에서 나타날 수 있고, 원인은 안과 검사로만 알 수 있어요.</p>" +
        "<p>처음 보이는 변화라면 가까운 안과에서 확인해 보세요. 한쪽 눈이 갑자기 흐려지거나 아래쪽 등 일부가 가려졌다면 " +
        "GLP-1 치료제에서 매우 드물게 보고된 시신경 이상(NAION)일 수 있으니 오늘 진료를 받고 처방한 의료진에게도 알려 주세요.</p></div>";
    } else {
      html = '<div class="card info"><span class="k">오늘 확인</span><p>두 눈 모두 격자가 고르게 보였어요. ' +
        "일주일에 한 번쯤 같은 방법으로 확인하면 변화를 알아차리기 쉬워요.</p></div>";
    }
    if (prev) {
      html += '<p class="eye-compare">' + eyeDate(prev.date) + " 확인과 비교 · 왼쪽 " + diffText(cur.L.length - prev.L.length) +
        ", 오른쪽 " + diffText(cur.R.length - prev.R.length) + "</p>";
    }
    html += '<div class="eye-pair"><div>' + miniGrid(cur.L) + "<span>왼쪽 눈</span></div><div>" + miniGrid(cur.R) + "<span>오른쪽 눈</span></div></div>";
    $("#eye-result").innerHTML = html;
  }
  function renderEyeHistory() {
    var list = state.eyeChecks.slice(0, -1).slice(-5).reverse();
    if (!list.length) { $("#eye-history").innerHTML = ""; return; }
    $("#eye-history").innerHTML = '<div class="sec-head"><h3>지난 기록</h3></div><div class="card list">' + list.map(function (c) {
      var n = c.L.length + c.R.length;
      return '<div class="row eye-row"><div class="main"><div class="name">' + eyeDate(c.date) + '</div><div class="meta">' +
        (n ? "왼쪽 " + c.L.length + "칸 · 오른쪽 " + c.R.length + "칸 표시" : "두 눈 모두 고르게 보임") + "</div></div>" +
        miniGrid(c.L) + miniGrid(c.R) + "</div>";
    }).join("") + "</div>";
  }
  function bindEye() {
    $("#btn-eye").addEventListener("click", function () { openEye("home"); });
    $("#btn-eye-start").addEventListener("click", function () { openEye("onboard"); });
    $("#amsler").addEventListener("click", function (e) {
      var c = e.target.closest("[data-cell]");
      if (!c || !eye || eye.step >= 2) return;
      var i = parseInt(c.getAttribute("data-cell"), 10), m = eye.marks[eye.step], k = m.indexOf(i);
      if (k >= 0) m.splice(k, 1); else m.push(i);
      c.classList.toggle("on", k < 0);
      updateEyeCount();
    });
    $("#btn-eye-next").addEventListener("click", function () {
      if (!eye) return;
      if (eye.step >= 2) {   // 시작하기 전(프로필 없음)에 연 경우 처음 화면으로
        if (state.profile) goHome(); else show("onboard");
        return;
      }
      eye.step++;
      if (eye.step === 2) saveEye();
      renderEye();
    });
  }

  /* ---------- 몸 변화 사진 비교 ----------
   * 같은 부위를 같은 자세로 찍어 날짜별로 쌓고, 처음(또는 고른 날)과 가장 최근 사진을 밀어서 비교한다.
   * 사진은 IndexedDB(이 기기)에만 저장하고 서버·시트로 보내지 않는다. 시트에는 이벤트(부위·장수)만 남긴다. */
  var BODY_PARTS = [{ id: "belly", label: "배" }, { id: "arm", label: "팔" }, { id: "thigh", label: "허벅지" }, { id: "face", label: "얼굴" }];
  var body = { part: "belly", before: null };
  var bodyDb = null, bodyUrls = {};
  function bodyOpen() {
    return new Promise(function (resolve, reject) {
      if (bodyDb) return resolve(bodyDb);
      if (!window.indexedDB) return reject(new Error("no_idb"));
      var req = indexedDB.open("fitlog_body", 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("photos", { keyPath: "id" }); };
      req.onsuccess = function () { bodyDb = req.result; resolve(bodyDb); };
      req.onerror = function () { reject(req.error || new Error("idb")); };
    });
  }
  function bodyTx(mode, fn) {
    return bodyOpen().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction("photos", mode), r = fn(tx.objectStore("photos"));
        tx.oncomplete = function () { resolve(r && r.result); };
        tx.onerror = function () { reject(tx.error || new Error("idb")); };
      });
    });
  }
  function bodyList(part) {
    return bodyTx("readonly", function (st) { return st.getAll(); }).then(function (all) {
      return (all || []).filter(function (r) { return !part || r.part === part; }).sort(function (a, b) { return a.ts - b.ts; });
    });
  }
  // 비교용 사진(maxPx)과 아래 줄에 쓸 작은 사진(288px)을 함께 만든다. 줄에 원본을 쓰면 장수만큼 메모리가 늘어 폰이 버벅인다.
  function shrinkPhoto(file, maxPx) {
    return shrinkBlobs(file, [{ max: maxPx, q: 0.82 }, { max: 288, q: 0.72 }]).then(function (b) { return { blob: b[0], thumb: b[1] }; });
  }
  // 사진 주소는 한 번 만들어 재사용한다(다시 그릴 때마다 새로 만들면 매번 사진을 다시 푼다)
  function bodyUrl(r, small) {
    var k = r.id + (small ? ":t" : ":f");
    return bodyUrls[k] || (bodyUrls[k] = URL.createObjectURL(small ? (r.thumb || r.blob) : r.blob));
  }
  function dropBodyUrls(id) {
    [":t", ":f"].forEach(function (s) {
      if (bodyUrls[id + s]) { URL.revokeObjectURL(bodyUrls[id + s]); delete bodyUrls[id + s]; }
    });
  }
  function bodyDate(ts) { var d = new Date(ts); return (d.getMonth() + 1) + "월 " + d.getDate() + "일"; }
  function partLabel(id) { return BODY_PARTS.filter(function (p) { return p.id === id; })[0].label; }
  function updateBodySub() {
    bodyList().then(function (all) {
      if (!all.length) return;
      var last = all[all.length - 1], d = Math.round((Date.now() - last.ts) / 86400000);
      $("#body-sub").textContent = "사진 " + all.length + "장 · 마지막 " + (d === 0 ? "오늘" : d + "일 전") + " " + partLabel(last.part);
    }).catch(function () { /* 저장소를 못 쓰면 기본 문구 유지 */ });
  }
  function openBody(from) {
    body.before = null;
    body.sweep = true;
    show("body");
    renderBody();
    track("body_open", from || "home");
  }
  function renderBody() {
    $("#body-parts").innerHTML = BODY_PARTS.map(function (p) {
      return '<button type="button" class="chip' + (p.id === body.part ? " on" : "") + '" data-part="' + p.id + '">' + p.label + "</button>";
    }).join("");
    bodyList(body.part).then(function (list) {
      var src = function (r) { return bodyUrl(r, false); };
      var label = partLabel(body.part);
      if (!list.length) {
        // 아직 사진이 없으면 예시 이미지(실제 사용자 사진 아님)로 비교 방식을 먼저 보여 준다
        var ex = "img/sample/body_" + body.part + "_";
        $("#body-compare").innerHTML = '<div class="ba" id="ba"><img src="' + ex + 'after.jpg" alt="예시: 8주 뒤 ' + label + ' 사진" decoding="async">' +
          '<div class="ba-before" id="ba-before"><img src="' + ex + 'before.jpg" alt="예시: 처음 ' + label + ' 사진" decoding="async"></div>' +
          '<i class="ba-line" id="ba-line"></i><span class="ba-tag l">예시 · 처음</span><span class="ba-tag r">예시 · 8주 뒤</span>' +
          '<input type="range" min="0" max="100" value="50" id="ba-range" aria-label="예시 처음과 8주 뒤 ' + label + ' 사진 비교"></div>' +
          '<p class="ba-meta">예시 이미지예요(실제 사용자 사진이 아니에요). 사진 위를 좌우로 밀어 보세요. 아직 ' + label +
          " 사진이 없어요. 같은 장소·자세로 첫 사진을 찍어 두면 다음부터 내 사진으로 이렇게 비교해 드려요.</p>";
        setBa(50);
        // 경계선 움직임은 화면을 열거나 부위를 바꿀 때 한 번만(사진을 밀거나 다시 그릴 때는 안 움직임)
        if (body.sweep) { body.sweep = false; sweepBa(); }
        $("#body-strip").innerHTML = "";
        return;
      }
      var after = list[list.length - 1];
      if (list.length === 1) {
        $("#body-compare").innerHTML = '<div class="ba"><img src="' + src(after) + '" alt="' + label + ' 사진"><span class="ba-tag l">' +
          bodyDate(after.ts) + '</span></div><p class="ba-meta">다음 사진을 찍으면 처음과 비교해 보여 드려요.</p>';
      } else {
        var before = list.filter(function (r) { return r.id === body.before && r.id !== after.id; })[0] || list[0];
        var days = Math.max(0, Math.round((after.ts - before.ts) / 86400000));
        $("#body-compare").innerHTML = '<div class="ba" id="ba"><img src="' + src(after) + '" alt="지금 ' + label + ' 사진">' +
          '<div class="ba-before" id="ba-before"><img src="' + src(before) + '" alt="처음 ' + label + ' 사진"></div>' +
          '<i class="ba-line" id="ba-line"></i><span class="ba-tag l">처음 · ' + bodyDate(before.ts) + '</span><span class="ba-tag r">지금 · ' +
          bodyDate(after.ts) + '</span><input type="range" min="0" max="100" value="50" id="ba-range" aria-label="처음과 지금 사진 비교"></div>' +
          '<p class="ba-meta">' + days + "일 사이의 변화예요. 사진 위를 좌우로 밀어 비교해 보세요.</p>";
        setBa(50);
      }
      var cur = list.length > 1 ? (list.filter(function (r) { return r.id === body.before && r.id !== after.id; })[0] || list[0]).id : null;
      $("#body-strip").innerHTML = '<div class="sec-head"><h3>' + label + " 기록 " + list.length + '장</h3><button class="text-btn" id="btn-body-del">최근 사진 지우기</button></div>' +
        '<div class="body-strip">' + list.map(function (r) {
          return '<button type="button" class="thumb' + (r.id === cur ? " sel" : "") + '" data-id="' + r.id + '"><img src="' + bodyUrl(r, true) +
            '" alt="" loading="lazy" decoding="async" width="72" height="96"><span>' + bodyDate(r.ts) + "</span></button>";
        }).join("") + "</div>" + (list.length > 2 ? '<p class="body-tip">사진을 누르면 그날을 비교 기준(처음)으로 바꿔요</p>' : "");
    }).catch(function () {
      $("#body-compare").innerHTML = '<div class="card body-empty"><strong>이 브라우저에서는 사진을 저장할 수 없어요</strong><p>시크릿 모드라면 일반 창에서 열어 주세요.</p></div>';
      $("#body-strip").innerHTML = "";
    });
  }
  function setBa(v) {
    var b = $("#ba-before"), l = $("#ba-line");
    if (b) b.style.clipPath = "inset(0 " + (100 - v) + "% 0 0)";
    if (l) l.style.left = v + "%";
  }
  // 예시 비교는 경계선을 한 번 좌우로 움직여, 밀면 바뀐다는 걸 먼저 보여 준다(손대면 멈춤)
  var baSweep = 0;
  function sweepBa() {
    var ba = $("#ba"), r = $("#ba-range");
    if (CALM || !ba || !r) return;
    var id = ++baSweep, keys = [50, 80, 26, 50], seg = 650, t0 = 0;
    var stop = function () { baSweep++; };
    r.addEventListener("pointerdown", stop, { once: true });
    r.addEventListener("keydown", stop, { once: true });
    var imgs = ba.querySelectorAll("img");
    Promise.all([].map.call(imgs, function (im) {
      return im.complete ? 0 : new Promise(function (ok) { im.onload = im.onerror = ok; });
    })).then(function () {
      setTimeout(function () { requestAnimationFrame(step); }, 350);
    });
    function step(now) {
      if (id !== baSweep || !document.contains(ba)) return;
      if (!t0) t0 = now;
      var k = Math.min((now - t0) / seg, keys.length - 1), i = Math.min(Math.floor(k), keys.length - 2), f = k - i;
      f = f < .5 ? 2 * f * f : 1 - Math.pow(-2 * f + 2, 2) / 2;
      var v = Math.round(keys[i] + (keys[i + 1] - keys[i]) * f);
      r.value = v;
      setBa(v);
      if (k < keys.length - 1) requestAnimationFrame(step);
    }
  }
  function bindBody() {
    $("#btn-body").addEventListener("click", function () { openBody("home"); });
    $("#btn-body-start").addEventListener("click", function () { openBody("onboard"); });
    $("#body-parts").addEventListener("click", function (e) {
      var b = e.target.closest("[data-part]");
      if (!b) return;
      body.part = b.getAttribute("data-part");
      body.before = null;
      body.sweep = true; // 부위마다 예시가 달라서, 바꾼 예시도 경계선을 한 번 움직여 보여 준다
      renderBody();
    });
    $("#body-compare").addEventListener("input", function (e) {
      if (e.target.id === "ba-range") setBa(parseInt(e.target.value, 10));
    });
    $("#body-strip").addEventListener("click", function (e) {
      if (e.target.closest("#btn-body-del")) {
        bodyList(body.part).then(function (list) {
          if (!list.length || !window.confirm(bodyDate(list[list.length - 1].ts) + " 사진을 지울까요?")) return;
          var id = list[list.length - 1].id;
          return bodyTx("readwrite", function (st) { return st.delete(id); }).then(function () { dropBodyUrls(id); renderBody(); toast("사진을 지웠어요"); });
        });
        return;
      }
      var t = e.target.closest("[data-id]");
      if (!t) return;
      body.before = t.getAttribute("data-id");
      renderBody();
    });
    $("#btn-body-shot").addEventListener("click", function () { $("#body-input").click(); });
    $("#body-input").addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      shrinkPhoto(file, 1080).then(function (p) {
        var rec = { id: Date.now().toString(36), part: body.part, ts: Date.now(), blob: p.blob, thumb: p.thumb };
        return bodyTx("readwrite", function (st) { return st.put(rec); });
      }).then(function () {
        body.before = null;
        renderBody();
        toast("사진을 이 휴대폰에 저장했어요");
        return bodyList(body.part);
      }).then(function (list) {
        track("body_photo", body.part + ":" + list.length);
      }).catch(function () { toast("사진을 저장하지 못했어요"); });
    });
  }

  function bindSymptom() {
    $("#sym-chips").addEventListener("click", function (e) {
      var b = e.target.closest("[data-sym]");
      if (!b) return;
      symSel = b.getAttribute("data-sym");
      $$("#sym-chips .chip").forEach(function (c) { c.classList.toggle("on", c === b); });
      $$("#flag-list .flag").forEach(function (c) { c.classList.remove("on"); });
    });
    $("#flag-list").addEventListener("click", function (e) {
      var b = e.target.closest("[data-flag]");
      if (!b) return;
      var on = !b.classList.contains("on");
      $$("#flag-list .flag").forEach(function (c) { c.classList.toggle("on", c === b && on); });
      $$("#sym-chips .chip").forEach(function (c) { c.classList.toggle("on", !on && c.getAttribute("data-sym") === "none"); });
      symSel = on ? b.getAttribute("data-flag") : "none";
    });
    $("#btn-recommend").addEventListener("click", renderResult);
  }

  /* ---------- 추천 결과 ---------- */
  function renderResult() {
    var left = remaining();
    var d = doseDays();
    var eaten = [];
    todayMeals().forEach(function (m) { m.items.forEach(function (it) { eaten.push(it.name); }); });
    var res = R.recommend(FOODS, { remaining: left, symptom: symSel, daysSinceDose: d, eatenToday: eaten });

    if (symSel !== "none") state.symptoms.push({ date: todayKey(), symptom: symSel });
    save();
    logRow("symptoms", {
      symptom: symSel, days_since_dose: d, remaining_g: left,
      recommended: res.items.map(function (it) { return it.food.name + ":" + it.grams; }).join("|")
    });
    track(res.stop ? "redflag" : "recommend", symSel);

    var html = "";
    if (res.stop) {
      html = '<div class="card stop"><svg class="stop-ic"><use href="#i-alert"/></svg>' +
        "<h2>음식 추천보다 의료진 상담이 먼저예요</h2><p>" + esc(res.flag.detail) + "</p>" +
        "<p>처방받은 병원이나 약국에 바로 문의해 주세요. 숨쉬기 힘들거나 의식이 흐려지면 119에 연락하세요.</p></div>" +
        '<p class="foot">고른 증상: ' + esc(res.flag.label) + ". 핏로그는 진단을 하지 않으며, 이 화면에서는 음식을 추천하지 않아요.</p>";
      $("#result-body").innerHTML = html;
      show("result");
      return;
    }

    var sym = res.symptom;
    if (sym.id !== "none") {
      var n = R.symptomDay(state.symptoms, sym.id);
      var w = sym.wegovy;
      html += '<div class="card info"><span class="k">' + esc(sym.label) + "</span>";
      if (w && state.profile.drug === "wegovy") {
        html += "<p>위고비 임상시험에서 <span class=\"num\">" + w.pct + "%</span>가 겪은 흔한 증상이에요. 지속기간 중앙값은 <span class=\"num\">" + w.median + "일</span>이었어요.</p>";
        html += "<p>기록상 " + n + "일째예요." + (n > w.median ? ' <span class="warn-line">중앙값보다 길어지고 있어요. 다음 진료 때 말씀해 보세요.</span>' : "") + "</p>";
      } else if (w) {
        html += "<p>GLP-1 계열 치료제에서 흔히 보고되는 증상이에요. 기록상 " + n + "일째예요.</p>";
      }
      html += "<p>" + esc(sym.tip) + "</p></div>";
    }

    if (res.done) {
      html += '<h2 class="title sm">오늘 목표를 채웠어요</h2><p class="desc sm">' + esc(res.notes[0]) + "</p>";
    } else {
      html += '<h2 class="title sm">남은 ' + left + "g, 이렇게 채워 보세요</h2>";
      if (res.notes.length) html += '<div class="notes">' + res.notes.map(function (t) { return "<p>" + esc(t) + "</p>"; }).join("") + "</div>";
      html += res.items.map(function (it) {
        var f = it.food;
        return '<div class="card rec"><div class="main"><div class="name">' + esc(f.name) + '</div><div class="amt">' + it.grams + "g" +
          (it.amount ? " · " + esc(it.amount) : "") + '</div><div class="tags">' +
          it.reasons.map(function (t) { return '<span class="tag">' + esc(t) + "</span>"; }).join("") + "</div></div>" +
          '<div class="p"><strong>' + fmt(it.protein) + "g</strong><span>단백질</span></div></div>";
      }).join("");
      html += '<div class="sum"><span>' + res.items.length + "가지 합계</span><b>" + fmt(res.total) + "g</b></div>";
      if (res.side && res.side.length) {
        html += '<div class="card"><span class="k">함께 드시면 좋아요</span><p class="side">' + res.side.map(function (f) { return esc(f.name); }).join(", ") + " 같은 식이섬유 음식과 물</p></div>";
      }
      if (!MOCK) html += '<div class="card ai" id="ai-card"><span class="badge ai">AI 한 줄 정리</span><p><i class="sk w90"></i></p></div>';
    }

    html += '<div class="card" id="ask-card"><span class="k">이 추천이 도움이 됐나요?</span><div class="ask">' +
      '<button class="btn ghost sm" data-help="yes">도움 됐어요</button><button class="btn ghost sm" data-help="no">아쉬워요</button></div></div>';
    if (!state.reviewed) {
      html += '<div class="card" id="review-card"><label class="k" for="in-review">써 보니 어땠나요? 한 줄 후기를 남겨 주세요</label>' +
        '<textarea id="in-review" maxlength="200" rows="2" placeholder="좋았던 점이나 아쉬운 점"></textarea>' +
        '<div class="review-foot"><small>확인을 거쳐 첫 화면에 이름 없이 보일 수 있어요. 이름·연락처는 적지 말아 주세요.</small>' +
        '<button class="btn sm" id="btn-review">남기기</button></div></div>';
    }
    html += '<div class="card" id="mail-card"><span class="k">매주 단백질 리포트를 메일로 받아 볼래요?</span>' +
      '<div class="email-row"><input id="in-email" type="email" placeholder="이메일 주소" autocomplete="email"><button class="btn sm" id="btn-email">받기</button></div></div>';
    html += '<p class="foot">추천은 식약처 영양성분 데이터와 앱 규칙으로 고른 예시예요. 진단, 처방, 용량 조언이 아니며, 담당 의료진의 안내가 우선이에요.</p>';

    $("#result-body").innerHTML = html;
    show("result");
    bindResult();

    if (!MOCK && !res.done && res.items.length) {
      post({
        action: "phrase", id: uid, symptom: sym.label, remaining: left,
        items: res.items.map(function (it) { return { name: it.food.name, amount: it.grams + "g", protein: it.protein }; })
      }, 8000).then(function (r) {
        if (!r.ok || !r.text) throw new Error("x");
        var card = $("#ai-card");
        if (card) card.querySelector("p").textContent = r.text;
      }).catch(function () {
        var card = $("#ai-card");
        if (card) card.remove();
      });
    }
  }
  function bindResult() {
    var ask = $("#ask-card");
    if (ask) ask.addEventListener("click", function (e) {
      var b = e.target.closest("[data-help]");
      if (!b) return;
      track("helpful", b.getAttribute("data-help"));
      ask.querySelector(".ask").outerHTML = '<div class="done-line"><svg><use href="#i-check"/></svg>의견을 남겼어요</div>';
    });
    var rb = $("#btn-review");
    if (rb) rb.addEventListener("click", function () {
      var v = $("#in-review").value.replace(/\s+/g, " ").trim();
      if (v.length < 2) {
        $("#in-review").focus();
        toast("후기를 한 줄 적어 주세요");
        return;
      }
      logRow("reviews", { text: v.slice(0, 200), meals: state.meals.length, utm: utm, device: device, variant: variant });
      track("review", v.length);
      state.reviewed = true;
      save();
      $("#review-card").innerHTML = '<div class="done-line"><svg><use href="#i-check"/></svg>후기를 남겼어요. 확인을 거쳐 첫 화면에 보일 수 있어요</div>';
    });
    var btn = $("#btn-email");
    if (btn) btn.addEventListener("click", function () {
      var v = $("#in-email").value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) {
        $("#in-email").focus();
        toast("이메일 주소를 확인해 주세요");
        return;
      }
      logRow("tab_final", { email: v, advice: "주간 리포트 신청(앱)" });
      track("email");
      $("#mail-card .email-row").outerHTML = '<div class="done-line"><svg><use href="#i-check"/></svg>신청했어요. 리포트 기능이 열리면 이 주소로 알려 드릴게요</div>';
    });
  }

  /* ---------- 승인된 한 줄 후기 (시작 화면) ---------- */
  // 시트 reviews 탭에서 사람이 show 열을 승인한 실제 후기만 나온다. 없으면 칸 자체를 숨긴다
  function dateLabel(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || "");
    return m ? parseInt(m[2], 10) + "월 " + parseInt(m[3], 10) + "일" : "";
  }
  function loadReviews() {
    if (MOCK) return;
    post({ action: "reviews" }, 8000).then(function (r) {
      if (!r || !r.ok || !r.items || !r.items.length) return;
      var el = $("#reviews");
      el.innerHTML = '<span class="k">써 본 사람들의 한 줄</span>' + r.items.slice(0, 3).map(function (it) {
        var d = dateLabel(it.date);
        return '<figure class="review"><blockquote>' + esc(it.text) + "</blockquote><figcaption>" +
          (d ? d + " · " : "") + "핏로그 사용자</figcaption></figure>";
      }).join("");
      el.hidden = false;
    }).catch(function () { /* 못 불러오면 칸을 숨긴 채 둔다 */ });
  }

  /* ---------- 시작 ---------- */
  function init() {
    if (MOCK) $("#mock-band").hidden = false;
    bindOnboard();
    bindHome();
    bindAnalyze();
    bindSheet();
    bindSymptom();
    bindEye();
    bindBody();
    track("visit", document.referrer || "");
    loadReviews();
    fetch("data/foods.json").then(function (r) { return r.json(); }).then(function (list) {
      FOODS = list;
      FOODS.forEach(function (f) { BY_NAME[f.name] = f; });
      if (window.Fuse) {
        fuse = new Fuse(FOODS, { keys: [{ name: "name", weight: 2 }, { name: "aliases", weight: 1 }], threshold: 0.4, ignoreLocation: true });
      }
      if (AB === "B") {
        $("#demo-row").innerHTML = sampleButtons();
        $("#demo-card").hidden = false;
        $("#demo-row").addEventListener("click", function (e) {
          var b = e.target.closest("[data-sample]");
          if (b) startSample(b.getAttribute("data-sample"), "onboard");
        });
      }
      if (state.profile) goHome();
      else { show("onboard"); renderOnboard(); }
    }).catch(function () {
      document.querySelector(".app").innerHTML = '<div class="state"><strong>음식 목록을 불러오지 못했어요</strong><p>새로고침해 주세요.</p></div>';
    });
  }
  init();
})();
