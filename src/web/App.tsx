import { IngestPage } from "./IngestPage.js";
import { StudyPage } from "./StudyPage.js";

/** `/ingest`는 PC 관제, 그 밖(`/`, `/study`)은 폰 학습 화면. 흐름은 docs/ux-flow.md */
export function App() {
  if (window.location.pathname.startsWith("/ingest")) return <IngestPage />;
  return <StudyPage />;
}
