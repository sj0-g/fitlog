"""
핏로그 XYZ 가설 검정

XYZ 가설: 적어도 10%(X)의 GLP-1 커뮤니티 유입 방문자(Y)는 출시 알림 이메일을 남길 것이다(Z).

  n = visitors 탭의 고유 방문자 수(쿠키 id 기준)
  x = tab_final 탭에서 이메일을 남긴 고유 방문자 수
  H0: p = 0.10   H1: p < 0.10   (교수님 노트북과 같은 왼쪽 단측: 기각되면 아이디어 실패)
  참고로 H1: p > 0.10 (오른쪽 단측: 기각되면 10% 초과를 통계적으로 입증)도 같이 출력

사용법
  python analysis/xyz_test.py --sheet <구글시트 URL 또는 ID>      # 시트를 '링크 있는 모든 사용자 보기'로 공개해야 함
  python analysis/xyz_test.py --visitors v.csv --final f.csv       # 시트에서 CSV로 내려받은 경우
  옵션: --p0 0.10  --since "2026-11-01 00:00:00"  --exclude ID1,ID2 (본인 테스트 쿠키 id 제외)
"""
import argparse
import re
import sys
import urllib.parse

import numpy as np
import pandas as pd
from scipy.stats import binomtest, norm
from statsmodels.stats.proportion import proportions_ztest

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


def sheet_csv_url(sheet, tab):
    m = re.search(r"/d/([a-zA-Z0-9_-]+)", sheet)
    sheet_id = m.group(1) if m else sheet
    return (f"https://docs.google.com/spreadsheets/d/{sheet_id}/gviz/tq?tqx=out:csv&sheet="
            + urllib.parse.quote(tab))


def load(args):
    if args.sheet:
        v = pd.read_csv(sheet_csv_url(args.sheet, "visitors"), dtype=str)
        f = pd.read_csv(sheet_csv_url(args.sheet, "tab_final"), dtype=str)
    else:
        v = pd.read_csv(args.visitors, dtype=str)
        f = pd.read_csv(args.final, dtype=str)
    return v.fillna(""), f.fillna("")


def z_test(x, n, p0):
    phat = x / n
    se = np.sqrt(p0 * (1 - p0) / n)
    z = (phat - p0) / se
    return phat, se, z, norm.cdf(z), 1 - norm.cdf(z)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sheet")
    ap.add_argument("--visitors")
    ap.add_argument("--final")
    ap.add_argument("--p0", type=float, default=0.10)
    ap.add_argument("--alpha", type=float, default=0.05)
    ap.add_argument("--since", help="이 시각 이후 방문만 사용 (time_stamp 문자열 비교)")
    ap.add_argument("--exclude", default="", help="제외할 쿠키 id, 쉼표 구분")
    ap.add_argument("--utm", default="", help="이 채널로 들어온 방문만 사용, 쉼표 구분 (예: everytime)")
    args = ap.parse_args()
    if not args.sheet and not (args.visitors and args.final):
        ap.error("--sheet 또는 --visitors/--final 중 하나가 필요합니다")

    v, f = load(args)
    exclude = {s.strip() for s in args.exclude.split(",") if s.strip()}
    v = v[~v["id"].isin(exclude)]
    f = f[~f["id"].isin(exclude)]
    if args.since:
        v = v[v["time_stamp"] >= args.since]
    if args.utm:
        keep = {u.strip() for u in args.utm.split(",") if u.strip()}
        v = v[v["utm"].isin(keep)]

    # 방문자별 첫 유입 채널
    first = v.sort_values("time_stamp").drop_duplicates("id", keep="first")
    visitors = set(first["id"])
    converted = set(f["id"]) & visitors
    n, x, p0 = len(visitors), len(converted), args.p0

    print("=" * 56)
    print("XYZ 가설: 적어도 {:.0%}의 GLP-1 커뮤니티 유입 방문자는".format(p0))
    print("          출시 알림 이메일을 남길 것이다")
    print("=" * 56)
    print(f"페이지뷰(전체 로그)     : {len(v)}")
    print(f"고유 방문자 n           : {n}")
    print(f"이메일 남긴 방문자 x    : {x}")
    print(f"이메일 행 수(중복 포함) : {len(f)}")
    if n == 0:
        print("방문 데이터가 없습니다.")
        return

    phat, se, z, p_left, p_right = z_test(x, n, p0)
    print(f"\n표본 전환율 p̂ = {phat:.3f}  (기준 X = {p0:.2f})")
    print(f"표준오차 SE = {se:.4f},  Z = {z:.3f}")

    stat, pval = proportions_ztest(x, n, p0, alternative="smaller", prop_var=p0)
    exact_l = binomtest(x, n, p=p0, alternative="less").pvalue
    exact_r = binomtest(x, n, p=p0, alternative="greater").pvalue

    print("\n[왼쪽 단측]  H0: p = {0}  vs  H1: p < {0}".format(p0))
    print(f"  Z-test p-value = {p_left:.4f}   (statsmodels: Z={stat:.3f}, p={pval:.4f})")
    print(f"  Binomial exact p-value = {exact_l:.4f}")
    if p_left < args.alpha:
        print(f"  → 유의수준 {args.alpha}에서 H0 기각: 전환율이 {p0:.0%}보다 낮다. 가설 실패.")
    else:
        print(f"  → H0 기각 못 함: 전환율이 {p0:.0%}보다 낮다고 볼 근거 없음. 가설 유지.")

    print("\n[오른쪽 단측]  H0: p = {0}  vs  H1: p > {0}".format(p0))
    print(f"  Z-test p-value = {p_right:.4f},  Binomial exact p-value = {exact_r:.4f}")
    if p_right < args.alpha:
        print(f"  → H0 기각: 전환율이 {p0:.0%}를 넘는다고 통계적으로 말할 수 있음.")
    else:
        print(f"  → H0 기각 못 함: {p0:.0%} 초과까지는 입증되지 않음.")

    if n * p0 < 10 or n * (1 - p0) < 10:
        print(f"\n※ n·p0 = {n * p0:.1f} < 10 이라 정규근사가 부정확할 수 있음 → Binomial exact 결과를 우선 보고")

    # 채널별
    first = first.assign(conv=first["id"].isin(converted).astype(int),
                         utm=first["utm"].replace("", "direct"))
    by = first.groupby("utm")["conv"].agg(방문자="count", 이메일="sum")
    by["전환율"] = (by["이메일"] / by["방문자"]).round(3)
    print("\n채널(utm)별 전환")
    print(by.sort_values("방문자", ascending=False).to_string())

    dev = first.groupby("device")["conv"].agg(방문자="count", 이메일="sum")
    print("\n기기별 전환")
    print(dev.to_string())


if __name__ == "__main__":
    main()
