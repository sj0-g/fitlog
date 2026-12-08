"""
핏로그 기말 XyZ 가설 검정 (런칭 후 지표)

주 가설: 적어도 X(기본 30%)의 홍보글 유입 방문자(Y)는 식사 사진 분석 결과를 끝까지 확인할 것이다(Z).
  n = events 탭에서 app 화면 visit 기록이 있는 고유 방문자(쿠키 id), utm이 홍보 채널인 사람만
  x = 그중 analyze_ok(사진 분석 성공) 기록이 있는 고유 방문자
  H0: p = X   H1: p < X   (수업 노트북과 같은 왼쪽 단측. 오른쪽 단측도 함께 출력)
  n·X >= 10 이면 1-표본 비율 Z검정, 아니면 Exact Binomial 검정을 주 결과로 쓴다.
  X = 30% 근거: 중간 기준(이메일, 10%)의 3배이자 '시작하기 60% × 사진 결과 50%'. 자세한 설명은 README 10장.

무작위 A/B: 예시 사진 (콜드 스타트)
  처음 온 방문자를 쿠키로 A(빈 화면 그대로) / B(예시 사진 3장)에 반씩 무작위 배정 (events.variant).
  H1: B의 '내 사진 분석 확인'·'내 식사 기록' 비율이 A보다 높다. 2-표본 비율 Z검정 + Fisher 정확 검정(오른쪽 단측).
  예시 결과는 analyze_ok로 세지 않고 sample_view로 따로 남기므로 주 가설 지표는 오염되지 않는다.
  ?ab=A|B 로 강제 지정한 기록(variant 끝 !)은 뺀다.

보조 분석: 이메일 전환율 중간(신청만 요구) vs 기말(써 본 뒤 리포트 신청)
  2-표본 비율 Z검정(합동 비율) + Fisher 정확 검정. 무작위 배정이 아니라는 한계를 같이 적는다.

사용법
  python analysis/final_test.py --sheet <구글시트 URL 또는 ID>
  python analysis/final_test.py --events events.csv --final tab_final.csv
  옵션: --p0 0.30  --utm everytime,dc_diet (이 채널만)  --exclude ID1,ID2 (본인 테스트 id)
        --mid-x 1 --mid-n 29 (중간발표 이메일 전환)  --out 결과.md  --fig 그림폴더
        --until "2026-12-08 12:00" (이 시각까지 서버에 남은 기록만 집계)
"""
import argparse
import os
import re
import sys
import urllib.parse

import numpy as np
import pandas as pd
from scipy.stats import binomtest, fisher_exact, norm

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

FUNNEL = [
    ("visit", "방문"),
    ("onboard_done", "시작하기"),
    ("photo_pick", "사진 올림"),
    ("analyze_ok", "분석 결과 확인"),
    ("meal_saved", "식사 기록"),
    ("recommend", "다음 끼니 추천"),
    ("email", "리포트 신청"),
]
NOT_PROMO = {"", "direct", "test", "me"}


def sheet_csv_url(sheet, tab):
    m = re.search(r"/d/([a-zA-Z0-9_-]+)", sheet)
    sheet_id = m.group(1) if m else sheet
    return f"https://docs.google.com/spreadsheets/d/{sheet_id}/gviz/tq?tqx=out:csv&sheet=" + urllib.parse.quote(tab)


def parse_time(s):
    """시트 server_time('2026. 12. 8 오전 1:19:49' 또는 ISO)을 Timestamp로. 못 읽으면 NaT"""
    m = re.match(r"\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*(오전|오후)\s*(\d{1,2}):(\d{2}):(\d{2})", str(s))
    if m:
        y, mo, d, ap, h, mi, se = m.groups()
        h = int(h) % 12 + (12 if ap == "오후" else 0)
        return pd.Timestamp(int(y), int(mo), int(d), h, int(mi), int(se))
    try:
        return pd.Timestamp(s)
    except (ValueError, TypeError):
        return pd.NaT


def load(args):
    if args.sheet:
        ev = pd.read_csv(sheet_csv_url(args.sheet, "events"), dtype=str)
        fin = pd.read_csv(sheet_csv_url(args.sheet, "tab_final"), dtype=str)
    else:
        ev = pd.read_csv(args.events, dtype=str)
        fin = pd.read_csv(args.final, dtype=str) if args.final else pd.DataFrame(columns=["id", "email", "advice"])
    return ev.fillna(""), fin.fillna("")


def proportion_test(x, n, p0):
    phat = x / n
    se = np.sqrt(p0 * (1 - p0) / n)
    z = (phat - p0) / se
    exact_less = binomtest(x, n, p0, alternative="less").pvalue
    exact_greater = binomtest(x, n, p0, alternative="greater").pvalue
    ci = binomtest(x, n, p0).proportion_ci(confidence_level=0.95, method="exact")
    return {
        "phat": phat, "z": z, "z_less": norm.cdf(z), "z_greater": 1 - norm.cdf(z),
        "exact_less": exact_less, "exact_greater": exact_greater, "ci": (ci.low, ci.high),
        "large": n * p0 >= 10 and n * (1 - p0) >= 10,
    }


def two_prop(x1, n1, x2, n2):
    if n1 == 0 or n2 == 0:
        return {"p1": float("nan"), "p2": float("nan"), "z": float("nan"), "p_greater": float("nan"), "fisher_greater": float("nan")}
    p1, p2 = x1 / n1, x2 / n2
    pool = (x1 + x2) / (n1 + n2)
    se = np.sqrt(pool * (1 - pool) * (1 / n1 + 1 / n2))
    z = (p2 - p1) / se if se > 0 else float("nan")
    _, fisher_p = fisher_exact([[x2, n2 - x2], [x1, n1 - x1]], alternative="greater")
    return {"p1": p1, "p2": p2, "z": z, "p_greater": 1 - norm.cdf(z), "fisher_greater": fisher_p}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheet")
    ap.add_argument("--events")
    ap.add_argument("--final")
    ap.add_argument("--p0", type=float, default=0.30)
    ap.add_argument("--alpha", type=float, default=0.05)
    ap.add_argument("--utm", default="", help="쉼표로 구분한 채널만 포함 (비우면 direct 제외 전부)")
    ap.add_argument("--exclude", default="", help="제외할 쿠키 id (본인 테스트)")
    ap.add_argument("--mid-x", type=int, default=1)
    ap.add_argument("--mid-n", type=int, default=29)
    ap.add_argument("--out")
    ap.add_argument("--fig")
    ap.add_argument("--until", help="집계 마감 시각 (예: 2026-12-08 12:00)")
    args = ap.parse_args()
    if not args.sheet and not args.events:
        ap.error("--sheet 또는 --events 가 필요합니다")

    ev, fin = load(args)
    ev = ev[ev.get("page", "app").astype(str).isin(["app", ""])] if "page" in ev else ev
    exclude = {s.strip() for s in args.exclude.split(",") if s.strip()}
    ev = ev[~ev["id"].isin(exclude)]
    cut_note = ""
    if args.until:
        until = pd.Timestamp(args.until)
        t = ev["server_time"].map(parse_time)
        late, unread = int((t > until).sum()), int(t.isna().sum())
        ev = ev[t <= until]
        cut_note = f", 집계 마감 {until:%Y-%m-%d %H:%M} (이후 기록 {late}줄 제외, 시각 못 읽은 줄 {unread}줄 제외)"

    # 방문자별 첫 채널(utm)
    visits = ev[ev["event"] == "visit"]
    first_utm = visits.groupby("id")["utm"].first()
    if args.utm:
        keep = {s.strip() for s in args.utm.split(",")}
        promo_ids = set(first_utm[first_utm.isin(keep)].index)
    else:
        promo_ids = set(first_utm[~first_utm.isin(NOT_PROMO)].index)

    def ids_with(event):
        return set(ev[(ev["event"] == event) & (ev["id"].isin(promo_ids))]["id"])

    n = len(promo_ids)
    lines = []
    say = lambda s="": lines.append(s)
    say("# 핏로그 기말 XyZ 검정 결과")
    say()
    say(f"표본: 홍보 채널로 app 화면에 들어온 고유 방문자 n = {n}명 (제외 id {len(exclude)}개{cut_note})")
    if n == 0:
        say("아직 표본이 없습니다.")
        print("\n".join(lines))
        return

    say()
    say("## 퍼널 (고유 방문자 수)")
    funnel = []
    for key, label in FUNNEL:
        c = n if key == "visit" else len(ids_with(key))
        funnel.append((label, c))
        say(f"- {label}: {c}명 ({c / n:.1%})")

    say()
    say("## 채널별")
    for ch, grp in first_utm[first_utm.index.isin(promo_ids)].groupby(first_utm):
        ids = set(grp.index)
        ok = len(ids & ids_with("analyze_ok"))
        say(f"- {ch}: 방문 {len(ids)}명, 분석 확인 {ok}명")

    x = len(ids_with("analyze_ok"))
    t = proportion_test(x, n, args.p0)
    say()
    say(f"## 주 가설: 적어도 {args.p0:.0%}의 방문자가 사진 분석 결과를 확인한다")
    say(f"x = {x}, n = {n}, p̂ = {t['phat']:.1%}, 95% 신뢰구간(Clopper-Pearson) {t['ci'][0]:.1%} ~ {t['ci'][1]:.1%}")
    say(f"H0: p = {args.p0} vs H1: p < {args.p0} (왼쪽 단측, α = {args.alpha})")
    main_p = t["z_less"] if t["large"] else t["exact_less"]
    method = "1-표본 비율 Z검정" if t["large"] else "Exact Binomial 검정 (n·p0 < 10)"
    say(f"- Z = {t['z']:.3f}, Z검정 p-value = {t['z_less']:.4f}")
    say(f"- Exact Binomial p-value = {t['exact_less']:.4f}")
    say(f"- 주 결과({method}): p-value = {main_p:.4f} → " +
        ("H0 기각: 기준에 못 미친다는 근거가 있음" if main_p < args.alpha else "H0 기각 못 함: 기준 미달이라는 근거는 없음"))
    say(f"- 참고(오른쪽 단측 H1: p > {args.p0}): Exact p-value = {t['exact_greater']:.4f}" +
        (" → 기준 초과를 통계적으로 입증" if t["exact_greater"] < args.alpha else ""))

    arms = sample_ab(ev, promo_ids, say)

    xe = len(ids_with("email"))
    ab = two_prop(args.mid_x, args.mid_n, xe, n)
    say()
    say("## 보조 분석: 이메일 전환 중간 vs 기말 (비무작위 비교)")
    say(f"- 중간(신청만 요구): {args.mid_x}/{args.mid_n} = {ab['p1']:.1%}")
    say(f"- 기말(써 본 뒤 리포트 신청): {xe}/{n} = {ab['p2']:.1%}")
    say(f"- 2-표본 비율 Z검정 (H1: 기말 > 중간): Z = {ab['z']:.3f}, p-value = {ab['p_greater']:.4f}")
    say(f"- Fisher 정확 검정 (H1: 기말 > 중간): p-value = {ab['fisher_greater']:.4f}")
    say("- 한계: 무작위 배정이 아니라 시기·채널·화면이 함께 달라졌다.")

    text = "\n".join(lines)
    print(text)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    if args.fig:
        draw(funnel, args.fig, (args.mid_x, args.mid_n), (xe, n))
        if arms:
            draw_ab(arms, args.fig)


AB_METRICS = [("onboard_done", "시작하기"), ("analyze_ok", "내 사진 분석 확인"), ("meal_saved", "내 식사 기록")]


def sample_ab(ev, ids, say):
    """예시 사진 무작위 A/B. 반환: {"A": {...}, "B": {...}} 또는 None"""
    say()
    say("## 무작위 A/B: 예시 사진 (A 빈 화면 / B 예시 사진 3장)")
    if "variant" not in ev.columns:
        say("- events 탭에 variant 열이 없어 건너뜀 (setupSheets 다시 실행 필요)")
        return None
    ev = ev[ev["id"].isin(ids)]
    forced = set(ev[ev["variant"].str.endswith("!")]["id"])
    v = ev[ev["variant"].isin(["A", "B"]) & ~ev["id"].isin(forced)].groupby("id")["variant"].first()
    groups = {k: set(v[v == k].index) for k in ("A", "B")}
    say(f"- 배정: A {len(groups['A'])}명, B {len(groups['B'])}명 (?ab 강제 지정 {len(forced)}명 제외)")
    if not groups["A"] or not groups["B"]:
        say("- 한쪽 그룹이 비어 있어 검정하지 않음")
        return None

    def has(event, g):
        return set(ev[(ev["event"] == event) & ev["id"].isin(g)]["id"])

    tried = has("sample_view", groups["B"])
    cta = has("sample_cta", groups["B"])
    say(f"- B에서 예시 사진을 눌러 본 사람: {len(tried)}명 ({len(tried) / len(groups['B']):.1%}), "
        f"예시 화면에서 '내 식사 사진 올리기'를 누른 사람: {len(cta)}명")
    arms = {k: {"n": len(g)} for k, g in groups.items()}
    for key, label in AB_METRICS:
        xa, xb = len(has(key, groups["A"])), len(has(key, groups["B"]))
        arms["A"][key], arms["B"][key] = xa, xb
        t = two_prop(xa, len(groups["A"]), xb, len(groups["B"]))
        say(f"- {label}: A {xa}/{len(groups['A'])} = {t['p1']:.1%}, B {xb}/{len(groups['B'])} = {t['p2']:.1%}"
            f" → Z = {t['z']:.3f}, p = {t['p_greater']:.4f}, Fisher p = {t['fisher_greater']:.4f} (H1: B > A)")
    say("- B는 시작 화면(입력 전)과 기록이 없는 홈 화면에서 예시를 볼 수 있다. sample_view 값의 @onboard·@home으로 어디서 봤는지 나뉜다.")
    say("- 해석: 그룹별 표본이 작으면 검정력이 낮아 '차이 없음'을 '효과 없음'으로 읽으면 안 된다.")
    return arms


def draw_ab(arms, folder):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    navy, gray = "#1f3a6b", "#c9ced6"
    labels = [l for _, l in AB_METRICS]
    x = np.arange(len(labels))
    fig, ax = plt.subplots(figsize=(6.4, 3.4), dpi=200)
    for i, (k, c, name) in enumerate([("A", gray, "A 빈 화면"), ("B", navy, "B 예시 사진")]):
        rates = [arms[k][m] / arms[k]["n"] * 100 for m, _ in AB_METRICS]
        bars = ax.bar(x + (i - 0.5) * 0.36, rates, 0.34, color=c, label=f"{name} (n={arms[k]['n']})")
        for b, r in zip(bars, rates):
            ax.text(b.get_x() + b.get_width() / 2, b.get_height() + 1, f"{r:.0f}%", ha="center", fontsize=8)
    ax.set_xticks(x, labels)
    ax.set_ylabel("방문자 대비 비율(%)")
    ax.spines[["top", "right"]].set_visible(False)
    ax.legend(frameon=False, fontsize=8)
    ax.set_title("예시 사진 무작위 A/B", loc="left", fontsize=11, fontweight="bold")
    fig.tight_layout()
    fig.savefig(os.path.join(folder, "sample_ab.png"))
    plt.close(fig)


def draw(funnel, folder, mid, fin):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager

    for name in ("Pretendard", "NanumSquare", "Malgun Gothic", "AppleGothic"):
        if any(name in f.name for f in font_manager.fontManager.ttflist):
            plt.rcParams["font.family"] = name
            break
    plt.rcParams["axes.unicode_minus"] = False
    navy, gray = "#1f3a6b", "#c9ced6"
    os.makedirs(folder, exist_ok=True)

    labels = [f[0] for f in funnel][::-1]
    vals = [f[1] for f in funnel][::-1]
    fig, ax = plt.subplots(figsize=(7.2, 3.6), dpi=200)
    bars = ax.barh(labels, vals, color=[navy if l == "분석 결과 확인" else gray for l in labels], height=0.6)
    for b, v in zip(bars, vals):
        ax.text(b.get_width() + max(vals) * 0.01, b.get_y() + b.get_height() / 2, f"{v}명", va="center", fontsize=9)
    ax.spines[["top", "right", "bottom"]].set_visible(False)
    ax.set_xticks([])
    ax.set_title("핏로그 기말 퍼널 (고유 방문자)", loc="left", fontsize=11, fontweight="bold")
    fig.tight_layout()
    fig.savefig(os.path.join(folder, "funnel.png"))
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(4.2, 3.2), dpi=200)
    rates = [mid[0] / mid[1] * 100, fin[0] / fin[1] * 100]
    bars = ax.bar(["중간\n(신청만)", "기말\n(써 본 뒤 신청)"], rates, color=[gray, navy], width=0.55)
    for b, r, (x, n) in zip(bars, rates, [mid, fin]):
        ax.text(b.get_x() + b.get_width() / 2, b.get_height() + 0.5, f"{r:.1f}%\n({x}/{n})", ha="center", fontsize=9)
    ax.spines[["top", "right"]].set_visible(False)
    ax.set_ylabel("이메일 전환율(%)")
    ax.set_ylim(0, max(rates) * 1.35 + 1)
    fig.tight_layout()
    fig.savefig(os.path.join(folder, "email_ab.png"))
    plt.close(fig)


if __name__ == "__main__":
    main()
