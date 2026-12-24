# @ihyeon/perf-median

별도 서버 없이 로컬 환경에서 Lighthouse를 N회 반복 측정해 **중앙값(Median)·분산(IQR)**, **리소스 유형별 초기 전송량 분해**, **실행 환경 지문 비교**, **예산 초과 회귀 게이트**를 수행하는 CLI 및 ESM/CJS 라이브러리입니다.

> English documentation: [README.md](https://github.com/hyeonse-swing/perf-median/blob/main/README.md)

![@ihyeon/perf-median 중앙값·IQR·리소스 전송량 HTML 비교 리포트 미리보기](https://raw.githubusercontent.com/hyeonse-swing/perf-median/main/docs/assets/perf-diff-report.png)

## 핵심 특징

- **반복 측정 중앙값 + IQR:** 단일 Lighthouse 측정의 CPU/네트워크 편차를 줄이기 위해 N회 반복 측정(선택 워밍업 포함) 후 모든 지표의 중앙값·최소·최대·IQR을 산출합니다.
- **리소스 유형별 초기 전송량 분해:** `total`, `script`, `stylesheet`, `font`, `image`, `media`, `document`, `other` 바이트를 분리해 어떤 에셋이 무거워졌는지 바로 특정합니다.
- **실행 환경 지문(Environment Fingerprint):** OS, CPU 코어 수, Chrome 버전, Lighthouse 버전, 프리셋, 경로를 기록해 서로 다른 조건의 결과를 비교할 때 명시적 경고를 표시합니다 (`--fail-on-env-mismatch`로 실패 처리 가능).
- **0-서버 리포트 & CI 게이트:** `--serve ./out` 정적 서버 또는 `--cmd` 자동 기동·종료를 지원하며 PR 코멘트용 Markdown, JSON, 단일 파일 다크/라이트 HTML 리포트를 출력합니다. 예산 초과 시 종료 코드 `1`을 반환합니다.
- **무의존성 `./core` 서브패스:** 통계·비교·예산·리포트 렌더링 로직은 `@ihyeon/perf-median/core`에서 Lighthouse 없이 독립적으로 불러올 수 있습니다.

## 빠른 시작

```bash
# 1. Node 및 Chrome/Chromium 탐색 상태 확인
npx -y @ihyeon/perf-median doctor

# 2. 정적 빌드 결과물을 동일 조건으로 5회 측정
npx -y @ihyeon/perf-median measure --serve ./out --runs 5 --warmup 1 --preset mobile --out ./perf-current.json

# 3. 베이스라인과 비교 + 예산 검사 + HTML 리포트 생성
npx -y @ihyeon/perf-median compare ./perf-baseline.json ./perf-current.json \
  --budget ./perf-budget.json \
  --format html \
  --out ./perf-diff.html
```

예산 키는 대소문자를 구분합니다. 알 수 없는 키가 있으면 `compare`는 보고서를 쓰기 전에 종료 코드 `1`을 반환합니다. 예를 들어 `maxLCPMs`를 입력하면 `maxLcpMs`를 제안합니다. API도 예산을 읽거나 평가할 때 알 수 없는 키를 거절합니다.

Lighthouse에서 필수 지표나 전송량을 측정하지 못하면 `measure`가 해당 항목을 알리고 종료합니다. 필수 값이 빠졌거나 FCP·LCP가 0ms인 보고서는 다시 측정해 주세요. 실제 측정값인 TBT 0ms, CLS 0, 전송량 0바이트는 유지됩니다. 접근성처럼 선택적인 점수가 빠진 보고서는 읽을 수 있지만, 예산에 그 점수의 최솟값을 지정한 경우 검사에 실패하고 측정되지 않은 지표를 표시합니다.

## 호환성

- **Node.js:** `^22.19.0 || ^24.0.0 || >=26.0.0`
- **브라우저:** 시스템 Chrome/Chromium, `CHROME_PATH`, `--chrome-path`, 또는 Playwright 캐시 Chromium 자동 탐색
- **모듈:** ESM (`import`) · CommonJS (`require`) · TypeScript `.d.ts` (`.` 및 `./core`)

## 라이선스

MIT © Hyeonse Im

## 개인정보와 보관

요청한 주소에서 측정하되 보고서·비교 결과·새 환경 지문에는 쿼리·프래그먼트·알려진 식별자 구간을 정제한 경로를 사용합니다. 조건별로 기준선을 구분하고 민감한 주소가 남은 이전 기준선은 다시 만드세요. Lighthouse 원본과 셸 기록도 비공개로 관리하세요.

주소를 가릴 때는 변형을 구분할 수 있도록 일정한 비교 키를 남깁니다. 반복 방문끼리 연결할 수 있으므로 익명 정보로 간주하지 마세요.
