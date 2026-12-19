# lotto-feed-bot (주간 로또 정적 JSON 자동 수집기)

매주 토요일 저녁 추첨 후 GitHub Actions(또는 로컬 스케줄러)에서 단 1회 실행되어 정적 JSON 피드를 생성·배포하는 저장소 템플릿입니다.

## 생성되는 정적 JSON 경로
- `data/latest.json`: 최신 회차 요약 정보
- `data/rounds/{회차}.json`: 회차별 당첨번호·보너스볼·등위별 당첨금 데이터
- `data/stores/{회차}.json`: 회차별 1등·2등 당첨 배출 판매점 목록

## 실행 방법
```bash
node ./scripts/sync-lotto.mjs
# 특정 회차 수동 지정 시:
node ./scripts/sync-lotto.mjs 1252
```
