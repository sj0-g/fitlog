"""공공데이터포털 표준데이터(식약처 식품영양성분)를 JSON으로 한 번에 받는다.

사용:
  python tools/fetch_mfds.py 15100070 raw/food_15100070.json   # 음식
  python tools/fetch_mfds.py 15100065 raw/raw_15100065.json    # 원재료성식품
  python tools/fetch_mfds.py 15100066 raw/proc_15100066.json   # 가공식품 (포털 제한으로 앞 50,000건)

포털 화면의 '전체 파일데이터 다운로드'가 쓰는 주소를 그대로 부른다. 요청 사이에 3초씩 쉰다.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request

UA = {"User-Agent": "Mozilla/5.0"}


def get(url):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read().decode("utf-8"))


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    pk, out = sys.argv[1], sys.argv[2]
    head = get(f"https://www.data.go.kr/download/columList.json?pk={pk}&ext=CSV")
    total, table = head["totalCount"], head["tableVO"]
    rows, per = [], 10000
    for page in range(1, -(-total // per) + 1):
        time.sleep(3)
        q = [("colNmList", c) for c in table["colNmList"]] + [
            ("totalCount", total), ("svcTableNm", table["svcTableNm"]), ("perPage", per), ("page", page)]
        rows += get("https://www.data.go.kr/download/standard.json?publicDataPk=" + pk + "&" + urllib.parse.urlencode(q))
        print(f"page {page}: {len(rows)}/{total}", file=sys.stderr)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"pk": pk, "fileName": head["fileName"], "cols": [c["columCode"] for c in head["columList"]],
                   "names": [c["columNm"] for c in head["columList"]], "rows": rows}, f, ensure_ascii=False)


if __name__ == "__main__":
    main()
