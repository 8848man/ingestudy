# Ingestudy (인제스터디)

작업 기록에서 막혔던 것을 매일 조금씩 학습 카드로 바꾸고, 그 결과가 다음 작업에서 실제로 나타나는지 확인하는 개인 학습 비서입니다.
명세는 [`SPEC.md`](SPEC.md)에 있습니다. 현재 **0단계 구현 중**이라 쓸 수 있는 기능은 아직 적습니다.

## 지금 되는 것
- 볼트 읽기 어댑터: Obsidian 볼트의 `projects/`·`wiki/` 아래 `.md`만 읽기 전용으로 읽습니다. 수정 시각·해시를 비교해 바뀐 파일만 처리합니다.
- Incident 파서: 프로젝트 월별 기록(`작업 방식 메모`·`해결된 이슈`)에서 막힘을 원문 그대로 뽑아 로컬 SQLite에 저장합니다.
- 로컬 서버(`127.0.0.1`에서만 열림)와 뽑은 막힘을 보여 주는 화면 하나.

## 아직 없는 것
막힘 분류, 학습 카드·문제·평가 생성(AI 학습 작업자), 학습·피드백 화면, 폰 PWA. 명세 15장의 단계 순서대로 만듭니다.

## 실행
Node.js 22.13 이상이 필요합니다(내장 `node:sqlite` 사용).

```sh
npm install
npm test            # 합성 fixture로 시험
npm run build
INGESTUDY_VAULT=/path/to/vault npm run scan   # 볼트에서 막힘 뽑기 (건수만 출력)
npm start           # http://127.0.0.1:4317
```

| 환경 변수 | 뜻 | 기본값 |
|---|---|---|
| `INGESTUDY_VAULT` | 볼트 루트 경로 | 없음 (scan 필수) |
| `INGESTUDY_DATA_DIR` | 앱 데이터(SQLite) 폴더 | `./data` |
| `INGESTUDY_PORT` | 서버 포트 | `4317` |

## 라이선스
MIT
