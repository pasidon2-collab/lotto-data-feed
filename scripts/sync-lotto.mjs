/**
 * lotto-feed-bot/scripts/sync-lotto.mjs
 * 외부 패키지 설치 없이 Node.js 20+ 내장 API만으로 동작하는 무인 정적 JSON 생성기
 *
 * [다중 소스 폴백 구조 (해외 클라우드 IP 차단 완벽 대비)]
 * 1순위: 공식 JSON 엔드포인트 조회
 * 2순위: 오픈소스 정적 미러 (smok95.github.io) 조회
 * 3순위: 다음(Daum) 포털 당첨번호 검색 요약 파싱 (해외 IP에서도 실시간 접속 가능)
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "../data");
const ROUNDS_DIR = path.join(DATA_DIR, "rounds");
const STORES_DIR = path.join(DATA_DIR, "stores");

// 제1회 추첨일: 2002-12-07 20:40 KST
function getExpectedRoundKST(now = new Date()) {
  const firstDrawMs = Date.parse("2002-12-07T20:40:00+09:00");
  const diffMs = now.getTime() - firstDrawMs;
  if (diffMs < 0) return 1;
  return Math.floor(diffMs / (7 * 24 * 60 * 60 * 1000)) + 1;
}

function getRoundDrawDateStr(drwNo) {
  const firstDrawMs = Date.parse("2002-12-07T12:00:00+09:00");
  const targetMs = firstDrawMs + (drwNo - 1) * 7 * 24 * 60 * 60 * 1000;
  const kst = new Date(targetMs + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

function isValidRoundObject(obj, expectedRound) {
  if (!obj || obj.drwNo !== expectedRound) return false;
  if (!Array.isArray(obj.numbers) || obj.numbers.length !== 6) return false;
  const set = new Set(obj.numbers);
  if (set.size !== 6) return false;
  for (const n of obj.numbers) {
    if (!Number.isInteger(n) || n < 1 || n > 45) return false;
  }
  if (!Number.isInteger(obj.bonus) || obj.bonus < 1 || obj.bonus > 45 || set.has(obj.bonus)) {
    return false;
  }
  return true;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 6000) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...options,
      signal: ctrl.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "application/json, text/html, */*",
        ...(options.headers || {}),
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(tid);
  }
}

// 소스 1: 공식 JSON API
async function tryOfficialRound(roundNum) {
  const urls = [
    `https://www.dhlottery.co.kr/lt645/selectPstLt645Info.do?srchLtEpsd=${roundNum}&_=${Date.now()}`,
    `https://www.dhlottery.co.kr/common.do?method=getLottoNumber&drwNo=${roundNum}`,
  ];
  for (const url of urls) {
    try {
      const res = await fetchWithTimeout(url, { headers: { Referer: "https://www.dhlottery.co.kr/" } });
      const json = await res.json();
      if (json?.data?.list?.length > 0) {
        const it = json.data.list[0];
        const drwNo = Number(it.ltEpsd);
        const rawDate = String(it.ltRflYmd || "");
        const date = rawDate.length === 8
          ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
          : getRoundDrawDateStr(drwNo);
        const nums = [it.tm1WnNo, it.tm2WnNo, it.tm3WnNo, it.tm4WnNo, it.tm5WnNo, it.tm6WnNo]
          .map(Number)
          .sort((a, b) => a - b);
        const rnk1Amt = Number(it.rnk1WnAmt || 0);
        const rnk1Cnt = Number(it.rnk1WnNope || 0);
        const out = {
          drwNo,
          date,
          numbers: nums,
          bonus: Number(it.bnsWnNo),
          prizes: {
            1: { amount: rnk1Amt, winners: rnk1Cnt },
            2: { amount: Number(it.rnk2WnAmt || 0), winners: Number(it.rnk2WnNope || 0) },
            3: { amount: Number(it.rnk3WnAmt || 0), winners: Number(it.rnk3WnNope || 0) },
            4: { amount: Number(it.rnk4WnAmt || 50000), winners: Number(it.rnk4WnNope || 0) },
            5: { amount: Number(it.rnk5WnAmt || 5000), winners: Number(it.rnk5WnNope || 0) },
          },
          totalSales: Number(it.rlvtEpsdSumNtslAmt || 0),
        };
        if (isValidRoundObject(out, roundNum)) return out;
      }
      if (json?.returnValue === "success" && Number(json.drwNo) === roundNum) {
        const nums = [json.drwtNo1, json.drwtNo2, json.drwtNo3, json.drwtNo4, json.drwtNo5, json.drwtNo6]
          .map(Number)
          .sort((a, b) => a - b);
        const out = {
          drwNo: roundNum,
          date: json.drwNoDate || getRoundDrawDateStr(roundNum),
          numbers: nums,
          bonus: Number(json.bnusNo),
          prizes: {
            1: { amount: Number(json.firstWinamnt || 0), winners: Number(json.firstPrzwnerCo || 0) },
            2: { amount: 0, winners: 0 },
            3: { amount: 0, winners: 0 },
            4: { amount: 50000, winners: 0 },
            5: { amount: 5000, winners: 0 },
          },
          totalSales: Number(json.totSellamnt || 0),
        };
        if (isValidRoundObject(out, roundNum)) return out;
      }
    } catch (_) {}
  }
  return null;
}

// 소스 2: 오픈 정적 미러 (해외 GitHub Actions IP에서도 100% 접속 가능)
async function tryStaticMirrorRound(roundNum) {
  try {
    const res = await fetchWithTimeout(`https://smok95.github.io/lotto/results/${roundNum}.json`);
    const json = await res.json();
    if (Number(json?.draw_no) === roundNum && Array.isArray(json.numbers)) {
      const divs = Array.isArray(json.divisions) ? json.divisions : [];
      const out = {
        drwNo: roundNum,
        date: (json.date || "").slice(0, 10) || getRoundDrawDateStr(roundNum),
        numbers: json.numbers.map(Number).sort((a, b) => a - b),
        bonus: Number(json.bonus_no),
        prizes: {
          1: { amount: Number(divs[0]?.prize || 0), winners: Number(divs[0]?.winners || 0) },
          2: { amount: Number(divs[1]?.prize || 0), winners: Number(divs[1]?.winners || 0) },
          3: { amount: Number(divs[2]?.prize || 0), winners: Number(divs[2]?.winners || 0) },
          4: { amount: 50000, winners: Number(divs[3]?.winners || 0) },
          5: { amount: 5000, winners: Number(divs[4]?.winners || 0) },
        },
        totalSales: Number(json.total_sales_amount || 0),
      };
      if (isValidRoundObject(out, roundNum)) return out;
    }
  } catch (_) {}
  return null;
}

// 소스 3: 포털 검색 요약 파싱 폴백 (추첨 직후 실시간 백업)
async function tryPortalFallbackRound(roundNum) {
  try {
    const q = encodeURIComponent(`${roundNum}회 로또 당첨번호`);
    const res = await fetchWithTimeout(`https://search.daum.net/search?w=tot&q=${q}`);
    const html = await res.text();
    if (!html.includes(`${roundNum}회`)) return null;
    const ballMatches = [...html.matchAll(/class="[^"]*ball[^"]*"[^>]*>(\d{1,2})</g)].map((m) => Number(m[1]));
    if (ballMatches.length >= 7) {
      const nums = ballMatches.slice(0, 6).sort((a, b) => a - b);
      const bonus = ballMatches[6];
      const out = {
        drwNo: roundNum,
        date: getRoundDrawDateStr(roundNum),
        numbers: nums,
        bonus,
        prizes: {
          1: { amount: 0, winners: 0 },
          2: { amount: 0, winners: 0 },
          3: { amount: 0, winners: 0 },
          4: { amount: 50000, winners: 0 },
          5: { amount: 5000, winners: 0 },
        },
        totalSales: 0,
      };
      if (isValidRoundObject(out, roundNum)) return out;
    }
  } catch (_) {}
  return null;
}

function extractRegion(addr = "") {
  const first = addr.trim().split(/\s+/)[0] || "기타";
  if (first.startsWith("서울")) return "서울";
  if (first.startsWith("경기")) return "경기";
  if (first.startsWith("인천")) return "인천";
  if (first.startsWith("부산")) return "부산";
  if (first.startsWith("대구")) return "대구";
  if (first.startsWith("광주") || first.startsWith("전남광주")) return "광주";
  if (first.startsWith("대전")) return "대전";
  if (first.startsWith("울산")) return "울산";
  if (first.startsWith("세종")) return "세종";
  if (first.startsWith("강원")) return "강원";
  if (first.startsWith("충북")) return "충북";
  if (first.startsWith("충남")) return "충남";
  if (first.startsWith("전북")) return "전북";
  if (first.startsWith("전남")) return "전남";
  if (first.startsWith("경북")) return "경북";
  if (first.startsWith("경남")) return "경남";
  if (first.startsWith("제주")) return "제주";
  if (addr.includes("인터넷") || addr.includes("dhlottery")) return "인터넷";
  return first;
}

// 회차별 1·2등 배출 판매점 수집 (가능할 때만 저장, 실패 시에도 당첨번호 발행을 막지 않음)
async function tryFetchStores(roundNum) {
  try {
    const url = `https://www.dhlottery.co.kr/wnprchsplcsrch/selectLtWnShp.do?srchWnShpRnk=all&srchLtEpsd=${roundNum}&srchShpLctn=&_=${Date.now()}`;
    const res = await fetchWithTimeout(url, { headers: { Referer: "https://www.dhlottery.co.kr/" } }, 7000);
    const json = await res.json();
    const list = json?.data?.list;
    if (!Array.isArray(list) || list.length === 0) return null;

    const firstMap = new Map();
    const secondList = [];

    for (const item of list) {
      const rank = Number(item.wnShpRnk || 0);
      const name = String(item.shpNm || "").trim();
      const address = String(item.shpAddr || "").trim();
      const rawType = String(item.atmtPsvYnTxt || item.atmtPsvYn || "자동");
      const type = rawType.includes("수동") ? (rawType.includes("반") ? "반자동" : "수동") : "자동";
      const entry = {
        name,
        type,
        region: extractRegion(address),
        address,
        count: 1,
      };
      if (rank === 1) {
        const key = `${name}|${address}|${type}`;
        if (firstMap.has(key)) firstMap.get(key).count++;
        else firstMap.set(key, entry);
      } else if (rank === 2) {
        secondList.push(entry);
      }
    }

    return {
      drwNo: roundNum,
      first: [...firstMap.values()],
      second: secondList,
    };
  } catch (_) {
    return null;
  }
}

async function fileExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function syncRound(roundNum) {
  const roundFile = path.join(ROUNDS_DIR, `${roundNum}.json`);
  let roundData = null;

  if (await fileExists(roundFile)) {
    const raw = await fs.readFile(roundFile, "utf8");
    const existing = JSON.parse(raw);
    if (isValidRoundObject(existing, roundNum) && existing.prizes?.[1]?.amount > 0) {
      console.log(`[SKIP] 제 ${roundNum}회 당첨번호 JSON이 이미 존재합니다.`);
      roundData = existing;
    }
  }

  if (!roundData) {
    console.log(`[FETCH] 제 ${roundNum}회 당첨번호 조회를 시작합니다...`);
    roundData =
      (await tryOfficialRound(roundNum)) ||
      (await tryStaticMirrorRound(roundNum)) ||
      (await tryPortalFallbackRound(roundNum));

    if (!roundData) {
      console.log(`[WAIT] 제 ${roundNum}회 추첨 결과가 아직 발표되지 않았거나 조회할 수 없습니다.`);
      return null;
    }

    await fs.writeFile(roundFile, JSON.stringify(roundData, null, 2), "utf8");
    console.log(`[SAVED] data/rounds/${roundNum}.json 저장 완료: [${roundData.numbers.join(", ")}] + ${roundData.bonus}`);
  }

  const storeFile = path.join(STORES_DIR, `${roundNum}.json`);
  if (!(await fileExists(storeFile))) {
    const stores = await tryFetchStores(roundNum);
    if (stores && (stores.first.length > 0 || stores.second.length > 0)) {
      await fs.writeFile(storeFile, JSON.stringify(stores, null, 2), "utf8");
      console.log(`[SAVED] data/stores/${roundNum}.json 저장 완료 (1등 ${stores.first.length}곳, 2등 ${stores.second.length}곳)`);
    }
  }

  return roundData;
}

async function main() {
  await fs.mkdir(ROUNDS_DIR, { recursive: true });
  await fs.mkdir(STORES_DIR, { recursive: true });

  const manualRound = Number(process.env.TARGET_ROUND || process.argv[2] || 0);
  const expected = manualRound > 0 ? manualRound : getExpectedRoundKST();

  // 최근 누락분이 있을 수 있으므로 직전 2개 회차까지 함께 점검
  const targets = manualRound > 0 ? [manualRound] : [expected - 2, expected - 1, expected].filter((r) => r >= 1);
  let latestObj = null;

  for (const r of targets) {
    const res = await syncRound(r);
    if (res && (!latestObj || res.drwNo >= latestObj.drwNo)) {
      latestObj = res;
    }
  }

  // 기존 rounds 폴더에서 가장 높은 회차를 확인하여 latest.json 갱신
  const files = await fs.readdir(ROUNDS_DIR);
  const roundNums = files
    .map((f) => Number(f.replace(".json", "")))
    .filter((n) => Number.isInteger(n) && n > 0)
    .sort((a, b) => b - a);

  if (roundNums.length > 0) {
    const maxNo = roundNums[0];
    const maxRaw = await fs.readFile(path.join(ROUNDS_DIR, `${maxNo}.json`), "utf8");
    const maxData = JSON.parse(maxRaw);
    await fs.writeFile(
      path.join(DATA_DIR, "latest.json"),
      JSON.stringify(
        {
          updatedAt: new Date().toISOString(),
          latestRound: maxNo,
          latestData: maxData,
        },
        null,
        2
      ),
      "utf8"
    );
    console.log(`[LATEST] data/latest.json 최신 회차 -> 제 ${maxNo}회`);
  }
}

main().catch((err) => {
  console.error("Sync error:", err);
  process.exit(1);
});
