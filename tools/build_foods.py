"""식약처 식품영양성분 표준데이터에서 핏로그 음식 목록(foods)을 만든다.

입력: tools/fetch_mfds.py로 받은 JSON 3개
  음식      15100070  전국통합식품영양성분정보(음식)표준데이터
  원재료성  15100065  전국통합식품영양성분정보_원재료성식품_표준데이터
  가공식품  15100066  전국통합식품영양성분정보_가공식품_표준데이터 (앞 50,000건)

출력:
  data/foods.csv         사람이 보는 표 (출처 코드 포함)
  site/data/foods.json   화면에서 쓰는 목록
  backend/Foods.gs       Apps Script에서 쓰는 목록 (var FOODS)

사용:
  python tools/build_foods.py --raw <JSON 폴더>

영양값은 데이터 그대로(100g 또는 100ml 기준)이고, 1인분·추천 분량은 앱 기본값이다.
"""
import argparse
import csv
import json
import os
import re
import statistics

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# 같은 음식이 여러 줄일 때 고르는 순서: 실제 분석값 먼저
ORIGIN_RANK = ["가정식(분석 함량)", "외식(분석함량)", "외식(재료량 기반 산출)", "산업체급식", "중고등학교급식", "초등학교급식"]

# (화면 이름, 출처, 데이터 이름 또는 정규식, 분류, 직접 붙이는 꼬리표, 1인분 g, 추천 분량 g, 추천 분량 표기, 다른 이름)
# 출처 F=음식, R=원재료성, P=가공식품(같은 종류 제품들의 중앙값)
# 분류: staple 밥·면·빵, soup 국·찌개, main 고기·생선, protein 달걀·두부, dairy 유제품·두유, side 반찬·과일
SPEC = [
    # 밥·죽·면·빵
    ("쌀밥", "F", "쌀밥", "staple", "", 210, 0, "", "흰밥,공깃밥,밥"),
    ("잡곡밥", "F", "잡곡밥", "staple", "", 210, 0, "", "현미잡곡밥,오곡밥"),
    ("현미밥", "F", "현미밥", "staple", "", 210, 0, "", ""),
    ("흰죽", "F", "흰죽", "staple", "soft", 300, 0, "", "쌀죽,미음"),
    ("전복죽", "F", "전복죽", "staple", "soft", 300, 300, "1그릇", ""),
    ("닭죽", "F", "닭죽", "staple", "soft", 300, 300, "1그릇", "닭고기죽"),
    ("소고기버섯죽", "F", "소고기버섯죽", "staple", "soft", 300, 300, "1그릇", "소고기죽,야채죽"),
    ("호박죽", "F", "호박죽", "staple", "soft", 300, 0, "", "단호박죽"),
    ("김밥", "F", "김밥", "staple", "", 230, 0, "", "야채김밥"),
    ("참치김밥", "F", "김밥_참치", "staple", "", 250, 0, "", ""),
    ("비빔밥", "F", "비빔밥", "staple", "", 450, 0, "", "돌솥비빔밥"),
    ("김치볶음밥", "F", "볶음밥_김치", "staple", "spicy", 350, 0, "", "볶음밥"),
    ("오므라이스", "F", "오므라이스", "staple", "", 400, 0, "", ""),
    ("라면", "F", "라면", "staple", "spicy", 550, 0, "", "컵라면"),
    ("잔치국수", "F", "잔치국수", "staple", "", 600, 0, "", "국수"),
    ("칼국수", "F", "칼국수", "staple", "", 700, 0, "", ""),
    ("물냉면", "F", "물냉면", "staple", "", 700, 0, "", "냉면"),
    ("우동", "F", "우동", "staple", "", 600, 0, "", ""),
    ("짜장면", "F", "짜장면", "staple", "", 600, 0, "", "자장면"),
    ("짬뽕", "F", "짬뽕", "staple", "spicy", 800, 0, "", ""),
    ("쌀국수", "F", "쌀국수", "staple", "", 600, 0, "", "포"),
    ("콩국수", "F", "콩국수", "staple", "", 600, 0, "", ""),
    ("떡볶이", "F", "떡볶이", "staple", "spicy", 200, 0, "", ""),
    ("떡국", "F", "떡국", "staple", "", 600, 0, "", "떡만둣국"),
    ("만두", "F", "만두_고기만두", "staple", "", 150, 0, "", "고기만두,찐만두"),
    ("식빵", "F", "식빵", "staple", "", 35, 0, "", "토스트,빵"),
    ("샌드위치", "F", "샌드위치", "staple", "", 200, 0, "", ""),
    ("햄버거", "F", "햄버거", "staple", "", 200, 0, "", "버거"),
    ("피자", "F", "피자", "staple", "", 150, 0, "", ""),
    ("찐 고구마", "F", "고구마_찐고구마", "staple", "soft", 150, 0, "", "고구마,군고구마"),
    ("찐 감자", "F", "감자_찐감자", "staple", "soft", 150, 0, "", "감자"),
    # 국·찌개
    ("미역국", "F", "미역국", "soup", "soft,liquid", 300, 0, "", "소고기미역국"),
    ("소고기무국", "F", "무국_소고기", "soup", "liquid", 300, 0, "", "뭇국,무국"),
    ("두부 된장국", "F", "된장국_두부", "soup", "liquid", 300, 0, "", "된장국"),
    ("달걀국", "F", "달걀국", "soup", "soft,liquid", 300, 300, "1그릇", "계란국"),
    ("북엇국", "F", "북어국", "soup", "soft,liquid", 350, 350, "1그릇", "북어국,황태국"),
    ("콩나물국", "F", "콩나물국", "soup", "liquid", 300, 0, "", ""),
    ("된장찌개", "F", "된장찌개", "soup", "liquid", 300, 0, "", ""),
    ("김치찌개", "F", "김치찌개", "soup", "spicy,liquid", 300, 0, "", ""),
    ("순두부찌개", "F", "순두부찌개_모듬", "soup", "spicy,liquid", 400, 0, "", ""),
    ("부대찌개", "F", "부대찌개", "soup", "spicy,liquid", 400, 0, "", ""),
    ("갈비탕", "F", "갈비탕", "soup", "liquid", 700, 0, "", ""),
    ("설렁탕", "F", "설렁탕", "soup", "liquid", 700, 0, "", ""),
    ("곰탕", "F", "곰탕", "soup", "liquid", 700, 0, "", "사골국"),
    ("삼계탕", "F", "삼계탕", "soup", "liquid", 1000, 0, "", ""),
    ("육개장", "F", "육개장", "soup", "spicy,liquid", 600, 0, "", ""),
    ("순대국", "F", "순대국", "soup", "liquid", 700, 0, "", "순댓국,순대국밥"),
    ("감자탕", "F", "감자탕", "soup", "spicy,liquid", 800, 0, "", "뼈해장국"),
    ("청국장찌개", "F", "청국장찌개", "soup", "liquid", 300, 0, "", "청국장"),
    ("동태찌개", "F", "동태찌개", "soup", "spicy,liquid", 400, 0, "", "동태탕"),
    ("대구탕", "F", "대구탕", "soup", "soft,liquid", 400, 400, "1그릇", "대구지리,생선탕"),
    # 고기·생선
    ("제육볶음", "F", "제육볶음", "main", "spicy", 150, 0, "", "돼지고기볶음"),
    ("소불고기", "F", "소불고기", "main", "", 150, 0, "", "불고기"),
    ("닭갈비", "F", "닭볶음(닭갈비)", "main", "spicy", 250, 0, "", ""),
    ("닭볶음탕", "F", "닭볶음탕", "main", "spicy", 300, 0, "", "닭도리탕"),
    ("찜닭", "F", "닭찜_안동찜닭", "main", "", 300, 0, "", "안동찜닭"),
    ("돼지고기 수육", "F", "제육(돼지고기 수육)", "main", "", 150, 100, "얇게 5~6점", "수육,보쌈"),
    ("삼겹살구이", "F", "삼겹살구이", "main", "", 150, 0, "", "삼겹살"),
    ("소등심구이", "F", "소등심구이", "main", "", 150, 0, "", "소고기구이,스테이크"),
    ("돈가스", "F", "돈가스", "main", "", 200, 0, "", "돈까스"),
    ("후라이드치킨", "F", "닭튀김", "main", "", 250, 0, "", "치킨,프라이드치킨"),
    ("양념치킨", "F", "닭튀김_양념", "main", "spicy", 250, 0, "", ""),
    ("고등어구이", "F", "고등어구이", "main", "", 100, 100, "반 마리", "고등어"),
    ("연어구이", "F", "연어구이", "main", "", 100, 100, "1토막", "연어스테이크"),
    ("삼치구이", "F", "삼치구이", "main", "", 100, 100, "1토막", "삼치"),
    ("갈치구이", "F", "갈치구이", "main", "", 100, 0, "", "갈치"),
    ("대구찜", "F", "대구찜", "main", "soft", 200, 0, "", ""),
    ("오징어볶음", "F", "오징어볶음", "main", "spicy", 150, 0, "", ""),
    ("순대", "F", "순대", "main", "", 150, 0, "", ""),
    ("탕수육", "F", "탕수육", "main", "", 200, 0, "", ""),
    ("연어회", "R", "연어류_대서양연어_육_생것_대표_평균", "main", "", 100, 100, "8~10점", "연어,생연어"),
    ("광어회", "R", "넙치류_넙치(광어)_육_생것_대표_평균", "main", "", 100, 100, "8~10점", "광어,회"),
    # 달걀·두부·닭가슴살
    ("삶은 달걀", "R", "달걀_삶은것", "protein", "soft", 50, 100, "2개", "삶은계란,계란,달걀"),
    ("달걀찜", "F", "달걀찜", "protein", "soft", 150, 150, "작은 뚝배기 1개", "계란찜"),
    ("달걀말이", "F", "달걀말이", "protein", "", 100, 0, "", "계란말이"),
    ("달걀프라이", "F", "달걀후라이", "protein", "", 50, 0, "", "계란후라이,계란프라이"),
    ("메추리알장조림", "F", "메추리알장조림", "protein", "", 60, 60, "6알", "메추리알"),
    ("두부", "P", r"(^|\s)(국산콩\s*)?두부$|부침두부|찌개두부|부침용|찌개용", "protein", "soft", 150, 150, "반 모", "생두부,부침두부"),
    ("순두부", "P", r"순두부$", "protein", "soft", 200, 200, "반 봉지", ""),
    ("연두부", "P", r"연두부", "protein", "soft", 120, 120, "작은 컵 1개", ""),
    ("두부부침", "F", "두부부침", "protein", "", 100, 0, "", "두부구이"),
    ("두부조림", "F", "두부조림", "protein", "", 100, 100, "반찬 1접시", ""),
    ("닭가슴살", "R", "닭고기_가슴(껍질 제거)_삶은것", "protein", "", 100, 100, "1덩이", "삶은닭가슴살,닭가슴살스테이크"),
    ("닭가슴살 샐러드", "F", "닭가슴살 샐러드_드레싱", "protein", "", 200, 200, "1접시", "닭가슴살샐러드"),
    # 유제품·두유
    ("우유", "R", "우유", "dairy", "soft,dairy,liquid", 200, 200, "1컵(200ml)", "흰우유"),
    ("그릭요거트", "P", r"그릭\s*요(구르|거)트.*플레인|플레인.*그릭\s*요(구르|거)트", "dairy", "soft,dairy", 100, 150, "작은 그릇 1개", "그릭요구르트"),
    ("플레인 요구르트", "P", r"^(?!.*그릭).*(요구르트|요거트).*(플레인|무가당)", "dairy", "soft,dairy", 100, 100, "1컵", "요거트,떠먹는요구르트"),
    ("두유", "P", r"두유$|두유\s*(190|200|무가당|오리지널)", "dairy", "soft,liquid", 190, 190, "1팩(190ml)", "콩우유"),
    ("슬라이스 치즈", "P", r"슬라이스\s*치즈|치즈\s*슬라이스", "dairy", "dairy", 20, 20, "1장", "치즈"),
    # 반찬·채소·과일
    ("배추김치", "F", "배추김치", "side", "spicy", 50, 0, "", "김치"),
    ("시금치나물", "F", "시금치나물", "side", "", 70, 0, "", "시금치무침"),
    ("콩나물무침", "F", "콩나물무침", "side", "", 70, 0, "", "콩나물"),
    ("멸치볶음", "F", "멸치볶음", "side", "", 30, 0, "", "잔멸치볶음"),
    ("잡채", "F", "잡채", "side", "", 100, 0, "", ""),
    ("채소 샐러드", "F", "샐러드_양상추", "side", "", 100, 0, "", "샐러드,양상추샐러드,그린샐러드"),
    ("단호박찜", "F", "단호박찜", "side", "soft", 150, 0, "", "단호박"),
    ("바나나", "R", "바나나_생것", "side", "soft", 100, 0, "", ""),
    ("사과", "R", "사과_생것", "side", "", 150, 0, "", ""),
    ("아보카도", "R", "아보카도_생것", "side", "", 70, 0, "", ""),
    ("아몬드", "R", "아몬드_볶은것", "side", "", 20, 0, "", "견과류,견과"),
]

# 가공식품 중앙값을 낼 때 볼 대분류
PROC_CATS = {
    "두부": ("두부류 또는 묵류",), "순두부": ("두부류 또는 묵류",), "연두부": ("두부류 또는 묵류",),
    "그릭요거트": ("유가공품류",), "플레인 요구르트": ("유가공품류",),
    "두유": ("음료류", "농산가공식품류"), "슬라이스 치즈": ("유가공품류",),
}


def num(v):
    try:
        return float(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def origin_rank(o):
    for i, key in enumerate(ORIGIN_RANK):
        if o.startswith(key[:6]):
            return i
    return len(ORIGIN_RANK)


def pick_exact(rows, name, generic_only):
    cand = [x for x in rows if x["FOOD_NM"] == name and (not generic_only or x.get("REST_NM") in ("해당없음", "", None))]
    cand = [x for x in cand if num(x.get("PROT")) is not None and x.get("NUT_CON_SRTR_QUA") in ("100g", "100ml")]
    if not cand:
        raise SystemExit(f"데이터에 없음: {name}")
    cand.sort(key=lambda x: (origin_rank(x.get("FOOD_ORIGIN_NM", "")), x["FOOD_CD"]))
    return cand[0]


def pick_median(rows, label, pattern, cats):
    rx = re.compile(pattern)
    cand = [x for x in rows if x.get("FOOD_LV3_NM") in cats and rx.search(x["FOOD_NM"])
            and num(x.get("PROT")) is not None and x.get("NUT_CON_SRTR_QUA") in ("100g", "100ml")]
    if len(cand) < 3:
        raise SystemExit(f"가공식품 제품이 너무 적음: {label} {len(cand)}개")
    med = {k: statistics.median([num(x.get(k)) or 0 for x in cand]) for k in ("PROT", "ENERC", "FATCE", "CHOCDF", "FIBTG")}
    basis = statistics.mode([x["NUT_CON_SRTR_QUA"] for x in cand])
    return med, basis, cand


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", required=True, help="fetch_mfds.py로 받은 JSON이 있는 폴더")
    args = ap.parse_args()
    load = lambda f: json.load(open(os.path.join(args.raw, f), encoding="utf-8"))["rows"]
    food, raw, proc = load("food_15100070.json"), load("raw_15100065.json"), load("proc_15100066.json")

    out = []
    for i, (name, src, key, cat, tags, serving, rec_g, rec_unit, aliases) in enumerate(SPEC, 1):
        tagset = [t for t in tags.split(",") if t]
        if src == "P":
            med, basis, cand = pick_median(proc, name, key, PROC_CATS[name])
            prot, kcal, fat, carb, fiber = (round(med[k], 2) for k in ("PROT", "ENERC", "FATCE", "CHOCDF", "FIBTG"))
            db = {"db_name": f"{name} 제품 {len(cand)}종 중앙값", "db_code": "", "db_source": "가공식품 15100066",
                  "db_origin": "제품 표시값 중앙값", "db_date": max(x.get("CRTR_YMD", "") for x in cand), "n_products": len(cand)}
        else:
            row = pick_exact(food if src == "F" else raw, key, src == "F")
            prot, kcal, fat, carb, fiber = (num(row.get(k)) for k in ("PROT", "ENERC", "FATCE", "CHOCDF", "FIBTG"))
            basis = row["NUT_CON_SRTR_QUA"]
            db = {"db_name": row["FOOD_NM"], "db_code": row["FOOD_CD"],
                  "db_source": "음식 15100070" if src == "F" else "원재료성 15100065",
                  "db_origin": row.get("FOOD_ORIGIN_NM", ""), "db_date": row.get("CRTR_YMD", ""), "n_products": ""}
        fat = fat or 0
        fiber = fiber or 0
        # 데이터로 붙이는 꼬리표
        if fat >= 10 or re.search("튀김|가스|치킨|탕수|삼겹|프라이", name):
            tagset.append("greasy")
        if fiber >= 2:
            tagset.append("fiber")
        out.append({
            "id": f"f{i:03d}", "name": name, "aliases": aliases, "cat": cat, "tags": ",".join(dict.fromkeys(tagset)),
            "rec": 1 if rec_g else 0, "rec_g": rec_g, "rec_unit": rec_unit, "serving_g": serving,
            "prot": round(prot, 2), "kcal": round(kcal or 0), "fat": round(fat, 2), "carb": round(carb or 0, 2), "fiber": round(fiber, 2),
            "basis": basis, **db,
        })

    names = [f["name"] for f in out]
    assert len(names) == len(set(names)), "이름 중복"

    os.makedirs(os.path.join(ROOT, "data"), exist_ok=True)
    with open(os.path.join(ROOT, "data", "foods.csv"), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(out[0].keys()))
        w.writeheader()
        w.writerows(out)

    slim_keys = ["id", "name", "aliases", "cat", "tags", "rec", "rec_g", "rec_unit", "serving_g", "prot", "kcal", "fat", "fiber", "basis"]
    slim = [{k: f[k] for k in slim_keys} for f in out]
    os.makedirs(os.path.join(ROOT, "site", "data"), exist_ok=True)
    with open(os.path.join(ROOT, "site", "data", "foods.json"), "w", encoding="utf-8") as f:
        json.dump(slim, f, ensure_ascii=False, separators=(",", ":"))

    gs_keys = ["id", "name", "aliases", "cat", "tags", "serving_g", "prot", "kcal", "fat", "basis"]
    lines = ["/* tools/build_foods.py가 만든 파일. 직접 고치지 말고 스크립트를 다시 실행할 것.",
             " * 영양값: 식약처 전국통합식품영양성분정보 표준데이터(공공데이터포털), 100g 또는 100ml 기준 */",
             "var FOODS = ["]
    for f in out:
        lines.append("  " + json.dumps({k: f[k] for k in gs_keys}, ensure_ascii=False) + ",")
    lines.append("];")
    with open(os.path.join(ROOT, "backend", "Foods.gs"), "w", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")

    print(f"음식 {len(out)}개, 추천 후보 {sum(f['rec'] for f in out)}개")
    for f in out:
        print(f"{f['id']} {f['name']:<10} 단백질 {f['prot']:>6}/{f['basis']:<5} 지방 {f['fat']:>5} [{f['tags']}] <- {f['db_name']} ({f['db_origin']})")


if __name__ == "__main__":
    main()
