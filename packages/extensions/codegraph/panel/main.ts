import { connectHost, type GuestProject, type HostReadyContext } from '@openchamber/sdk';
import { GUEST_UI_LOOK_CSS, applyHostReady, mountButton, mountSearchField, mountSelect, mountTabs } from '@openchamber/sdk/ui';
import { z } from 'zod';

const COPY = {
  en: { title: 'Code Map', search: 'Search symbols', callers: 'Callers', callees: 'Callees', impact: 'Impact', noIndex: 'No index for this project yet', noIndexHint: 'Open the project once and confirm indexing, then come back.', noResults: 'No symbols match', none: 'None', refresh: 'Refresh', loading: 'Reading the index…', failed: 'The code map could not be read', back: 'Back to results', symbols: 'symbols', files: 'files', tabCalls: 'Call graph', tabImpact: 'Impact', pick: 'Search for a symbol above and pick it to see its callers, callees and everything it affects.', noCalls: 'No recorded calls', depth: 'depth', project: 'Project', focus: 'Selected symbol', slow: 'Reading this index timed out. Very large repositories can take a while; try again later or pick another project.' },
  de: { title: 'Codekarte', search: 'Symbole suchen', callers: 'Aufrufer', callees: 'Aufgerufene', impact: 'Auswirkung', noIndex: 'Für dieses Projekt gibt es noch keinen Index', noIndexHint: 'Öffne das Projekt einmal und bestätige die Indexierung, dann komm zurück.', noResults: 'Keine Symbole gefunden', none: 'Keine', refresh: 'Aktualisieren', loading: 'Index wird gelesen…', failed: 'Die Codekarte konnte nicht gelesen werden', back: 'Zurück zu den Ergebnissen', symbols: 'Symbole', files: 'Dateien', tabCalls: 'Aufrufgraph', tabImpact: 'Auswirkung', pick: 'Suche oben nach einem Symbol und wähle es, um Aufrufer, Aufgerufene und die Auswirkung zu sehen.', noCalls: 'Keine Aufrufe erfasst', depth: 'Tiefe', project: 'Projekt', focus: 'Ausgewähltes Symbol', slow: 'Das Lesen dieses Index ist abgelaufen. Sehr große Repositorys brauchen manchmal lange; später erneut versuchen oder ein anderes Projekt wählen.' },
  fr: { title: 'Carte du code', search: 'Rechercher des symboles', callers: 'Appelants', callees: 'Appelés', impact: 'Impact', noIndex: "Aucun index pour ce projet pour l'instant", noIndexHint: 'Ouvrez le projet une fois et confirmez l’indexation, puis revenez.', noResults: 'Aucun symbole ne correspond', none: 'Aucun', refresh: 'Actualiser', loading: "Lecture de l'index…", failed: 'Impossible de lire la carte du code', back: 'Retour aux résultats', symbols: 'symboles', files: 'fichiers', tabCalls: 'Graphe d’appels', tabImpact: 'Impact', pick: 'Recherchez un symbole ci-dessus, puis sélectionnez-le pour voir ses appelants, ses appelés et son impact.', noCalls: 'Aucun appel enregistré', depth: 'profondeur', project: 'Projet', focus: 'Symbole sélectionné', slow: 'La lecture de cet index a expiré. Les très grands dépôts peuvent être lents ; réessayez plus tard ou choisissez un autre projet.' },
  nl: { title: 'Codewijzer', search: 'Symbolen zoeken', callers: 'Aanroepers', callees: 'Aangeroepenen', impact: 'Impact', noIndex: 'Nog geen index voor dit project', noIndexHint: 'Open het project één keer en bevestig indexeren, kom dan terug.', noResults: 'Geen symbolen gevonden', none: 'Geen', refresh: 'Vernieuwen', loading: 'Index wordt gelezen…', failed: 'De codewijzer kon niet worden gelezen', back: 'Terug naar resultaten', symbols: 'symbolen', files: 'bestanden', tabCalls: 'Aanroepgraaf', tabImpact: 'Impact', pick: 'Zoek hierboven een symbool en kies het om aanroepers, aangeroepenen en de impact te zien.', noCalls: 'Geen aanroepen vastgelegd', depth: 'diepte', project: 'Project', focus: 'Geselecteerd symbool', slow: 'Het lezen van deze index duurde te lang. Zeer grote repositories kunnen traag zijn; probeer het later opnieuw of kies een ander project.' },
  'zh-CN': { title: '代码地图', search: '搜索符号', callers: '调用方', callees: '被调用', impact: '影响范围', noIndex: '本项目尚未建立索引', noIndexHint: '打开一次项目并确认建立索引，然后回到这里。', noResults: '没有匹配的符号', none: '无', refresh: '刷新', loading: '正在读取索引…', failed: '无法读取代码地图', back: '返回结果', symbols: '个符号', files: '个文件', tabCalls: '调用关系', tabImpact: '影响范围', pick: '在上方搜索一个符号并选中，即可查看它的调用方、被调用方与影响范围。', noCalls: '没有记录到的调用', depth: '深度', project: '项目', focus: '当前符号', slow: '索引读取超时。超大型仓库首次查询可能很慢，请稍后重试或换一个项目。' },
  'zh-TW': { title: '程式碼地圖', search: '搜尋符號', callers: '呼叫方', callees: '被呼叫', impact: '影響範圍', noIndex: '本專案尚未建立索引', noIndexHint: '開啟一次專案並確認建立索引，然後回到這裡。', noResults: '沒有符合的符號', none: '無', refresh: '重新整理', loading: '正在讀取索引…', failed: '無法讀取程式碼地圖', back: '返回結果', symbols: '個符號', files: '個檔案', tabCalls: '呼叫關係', tabImpact: '影響範圍', pick: '在上方搜尋一個符號並選取，即可查看它的呼叫方、被呼叫方與影響範圍。', noCalls: '沒有記錄到的呼叫', depth: '深度', project: '專案', focus: '目前符號', slow: '讀取索引逾時。超大型倉庫首次查詢可能很慢，請稍後重試或換一個專案。' },
  uk: { title: 'Карта коду', search: 'Пошук символів', callers: 'Виклики', callees: 'Викликає', impact: 'Вплив', noIndex: 'Для цього проєкту ще немає індексу', noIndexHint: 'Відкрийте проєкт один раз і підтвердьте індексацію, потім поверніться.', noResults: 'Символів не знайдено', none: 'Немає', refresh: 'Оновити', loading: 'Читання індексу…', failed: 'Не вдалося прочитати карту коду', back: 'Назад до результатів', symbols: 'символів', files: 'файлів', tabCalls: 'Граф викликів', tabImpact: 'Вплив', pick: 'Знайдіть символ вище й виберіть його, щоб побачити виклики, викликувані та вплив.', noCalls: 'Викликів не зафіксовано', depth: 'глибина', project: 'Проєкт', focus: 'Вибраний символ', slow: 'Читання індексу перевищило час очікування. Дуже великі репозиторії можуть оброблятися довго; спробуйте пізніше або виберіть інший проєкт.' },
  es: { title: 'Mapa de código', search: 'Buscar símbolos', callers: 'Llamadores', callees: 'Llamados', impact: 'Impacto', noIndex: 'Aún no hay índice para este proyecto', noIndexHint: 'Abre el proyecto una vez y confirma la indexación; luego vuelve.', noResults: 'Ningún símbolo coincide', none: 'Ninguno', refresh: 'Actualizar', loading: 'Leyendo el índice…', failed: 'No se pudo leer el mapa de código', back: 'Volver a los resultados', symbols: 'símbolos', files: 'archivos', tabCalls: 'Grafo de llamadas', tabImpact: 'Impacto', pick: 'Busca un símbolo arriba y selecciónalo para ver sus llamadores, llamados e impacto.', noCalls: 'No hay llamadas registradas', depth: 'profundidad', project: 'Proyecto', focus: 'Símbolo seleccionado', slow: 'Se agotó el tiempo al leer este índice. Los repositorios muy grandes pueden tardar; inténtalo más tarde o elige otro proyecto.' },
  'pt-BR': { title: 'Mapa do código', search: 'Pesquisar símbolos', callers: 'Chamadores', callees: 'Chamados', impact: 'Impacto', noIndex: 'Ainda não há índice para este projeto', noIndexHint: 'Abra o projeto uma vez e confirme a indexação, depois volte.', noResults: 'Nenhum símbolo corresponde', none: 'Nenhum', refresh: 'Atualizar', loading: 'Lendo o índice…', failed: 'Não foi possível ler o mapa do código', back: 'Voltar aos resultados', symbols: 'símbolos', files: 'arquivos', tabCalls: 'Grafo de chamadas', tabImpact: 'Impacto', pick: 'Pesquise um símbolo acima e selecione-o para ver chamadores, chamados e impacto.', noCalls: 'Nenhuma chamada registrada', depth: 'profundidade', project: 'Projeto', focus: 'Símbolo selecionado', slow: 'A leitura deste índice expirou. Repositórios muito grandes podem demorar; tente novamente mais tarde ou escolha outro projeto.' },
  ko: { title: '코드 맵', search: '심볼 검색', callers: '호출자', callees: '피호출자', impact: '영향 범위', noIndex: '이 프로젝트에는 아직 인덱스가 없습니다', noIndexHint: '프로젝트를 한 번 열어 인덱싱을 확인한 뒤 다시 오세요.', noResults: '일치하는 심볼이 없습니다', none: '없음', refresh: '새로 고침', loading: '인덱스를 읽는 중…', failed: '코드 맵을 읽을 수 없습니다', back: '결과로 돌아가기', symbols: '개 심볼', files: '개 파일', tabCalls: '호출 그래프', tabImpact: '영향 범위', pick: '위에서 심볼을 검색하고 선택하면 호출자, 피호출자, 영향 범위를 볼 수 있습니다.', noCalls: '기록된 호출이 없습니다', depth: '깊이', project: '프로젝트', focus: '선택한 심볼', slow: '인덱스를 읽는 시간이 초과되었습니다. 매우 큰 저장소는 오래 걸릴 수 있으니 나중에 다시 시도하거나 다른 프로젝트를 선택하세요.' },
  pl: { title: 'Mapa kodu', search: 'Szukaj symboli', callers: 'Wywołujący', callees: 'Wywoływane', impact: 'Wpływ', noIndex: 'Ten projekt nie ma jeszcze indeksu', noIndexHint: 'Otwórz projekt raz i potwierdź indeksowanie, a potem wróć.', noResults: 'Brak pasujących symboli', none: 'Brak', refresh: 'Odśwież', loading: 'Odczytywanie indeksu…', failed: 'Nie udało się odczytać mapy kodu', back: 'Wróć do wyników', symbols: 'symboli', files: 'plików', tabCalls: 'Graf wywołań', tabImpact: 'Wpływ', pick: 'Wyszukaj symbol powyżej i wybierz go, aby zobaczyć wywołujących, wywoływane i wpływ.', noCalls: 'Brak zapisanych wywołań', depth: 'głębokość', project: 'Projekt', focus: 'Wybrany symbol', slow: 'Odczyt tego indeksu przekroczył limit czasu. Bardzo duże repozytoria mogą trwać długo; spróbuj później lub wybierz inny projekt.' },
  ja: { title: 'コードマップ', search: 'シンボルを検索', callers: '呼び出し元', callees: '呼び出し先', impact: '影響範囲', noIndex: 'このプロジェクトにはまだインデックスがありません', noIndexHint: 'プロジェクトを一度開いてインデックス作成を確認してから戻ってください。', noResults: '一致するシンボルがありません', none: 'なし', refresh: '更新', loading: 'インデックスを読み込み中…', failed: 'コードマップを読み込めませんでした', back: '結果に戻る', symbols: 'シンボル', files: 'ファイル', tabCalls: 'コールグラフ', tabImpact: '影響範囲', pick: '上でシンボルを検索して選択すると、呼び出し元・呼び出し先・影響範囲を表示します。', noCalls: '記録された呼び出しはありません', depth: '深さ', project: 'プロジェクト', focus: '選択中のシンボル', slow: 'このインデックスの読み込みがタイムアウトしました。非常に大きなリポジトリは時間がかかります。後で再試行するか別のプロジェクトを選んでください。' },
  tr: { title: 'Kod haritası', search: 'Sembol ara', callers: 'Çağıranlar', callees: 'Çağrılanlar', impact: 'Etki', noIndex: 'Bu proje için henüz dizin yok', noIndexHint: 'Projeyi bir kez açıp dizinlemeyi onaylayın, sonra dönün.', noResults: 'Eşleşen sembol yok', none: 'Yok', refresh: 'Yenile', loading: 'Dizin okunuyor…', failed: 'Kod haritası okunamadı', back: 'Sonuçlara dön', symbols: 'sembol', files: 'dosya', tabCalls: 'Çağrı grafiği', tabImpact: 'Etki', pick: 'Yukarıda bir sembol arayın ve seçin; çağıranları, çağrılanları ve etkiyi görün.', noCalls: 'Kayıtlı çağrı yok', depth: 'derinlik', project: 'Proje', focus: 'Seçili sembol', slow: 'Bu dizini okuma zaman aşımına uğradı. Çok büyük depolar yavaş olabilir; daha sonra tekrar deneyin veya başka bir proje seçin.' },
  ar: { title: 'خريطة الشيفرة', search: 'ابحث عن الرموز', callers: 'المستدعُون', callees: 'المستدعَون', impact: 'التأثير', noIndex: 'لا يوجد فهرس لهذا المشروع بعد', noIndexHint: 'افتح المشروع مرة واحدة وأكّد الفهرسة ثم عُد.', noResults: 'لا توجد رموز مطابقة', none: 'لا شيء', refresh: 'تحديث', loading: 'جارٍ قراءة الفهرس…', failed: 'تعذرت قراءة خريطة الشيفرة', back: 'العودة إلى النتائج', symbols: 'رموز', files: 'ملفات', tabCalls: 'مخطط الاستدعاء', tabImpact: 'التأثير', pick: 'ابحث عن رمز أعلاه واختره لعرض المستدعِين والمستدعَين ونطاق التأثير.', noCalls: 'لا توجد استدعاءات مسجلة', depth: 'العمق', project: 'المشروع', focus: 'الرمز المحدد', slow: 'انتهت مهلة قراءة هذا الفهرس. قد تستغرق المستودعات الكبيرة وقتًا طويلاً؛ أعد المحاولة لاحقًا أو اختر مشروعًا آخر.' },
  he: { title: 'מפת קוד', search: 'חיפוש סמלים', callers: 'קוראים', callees: 'נקראים', impact: 'השפעה', noIndex: 'אין עדיין אינדקס לפרויקט הזה', noIndexHint: 'פתחו את הפרויקט פעם אחת ואשרו יצירת אינדקס, ואז חזרו.', noResults: 'אין סמלים תואמים', none: 'אין', refresh: 'רענון', loading: 'קורא את האינדקס…', failed: 'לא ניתן לקרוא את מפת הקוד', back: 'חזרה לתוצאות', symbols: 'סמלים', files: 'קבצים', tabCalls: 'גרף קריאות', tabImpact: 'השפעה', pick: 'חפשו סמל למעלה ובחרו אותו כדי לראות קוראים, נקראים והשפעה.', noCalls: 'אין קריאות מתועדות', depth: 'עומק', project: 'פרויקט', focus: 'סמל נבחר', slow: 'פסק הזמן של קריאת האינדקס. מאגרים גדולים מאוד עלולים להיות איטיים; נסו שוב מאוחר יותר או בחרו פרויקט אחר.' },
} as const;

const symbolSchema = z.object({ name: z.string(), kind: z.string(), filePath: z.string(), startLine: z.number().optional() });
const statusSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    initialized: z.boolean(),
    reason: z.string().optional(),
    nodeCount: z.number().optional(),
    fileCount: z.number().optional(),
    edgeCount: z.number().optional(),
  }),
});
const querySchema = z.object({
  ok: z.literal(true),
  data: z.array(z.object({
    name: z.string(), kind: z.string(), filePath: z.string(), startLine: z.number(),
    endLine: z.number().nullable(), signature: z.string().nullable(), isExported: z.boolean(), language: z.string().nullable(),
  })),
});
const graphSchema = z.object({
  ok: z.literal(true),
  data: z.object({ symbol: z.string(), callers: z.array(symbolSchema), callees: z.array(symbolSchema) }),
});
const impactSchema = z.object({
  ok: z.literal(true),
  data: z.object({ symbol: z.string(), depth: z.number(), nodeCount: z.number(), edgeCount: z.number(), affected: z.array(symbolSchema) }),
});
const failureSchema = z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) });

type SymbolNode = z.infer<typeof symbolSchema>;
type Hit = z.infer<typeof querySchema>['data'][number];
type Graph = z.infer<typeof graphSchema>['data'];
type Impact = z.infer<typeof impactSchema>['data'];
type Selected = { name: string; kind: string; filePath: string; startLine?: number; signature?: string | null };
type View = 'calls' | 'impact';

const SVG_NS = 'http://www.w3.org/2000/svg';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('Missing root');
root.className = 'cm';

const style = document.createElement('style');
style.textContent = `${GUEST_UI_LOOK_CSS}
.cm { display: flex; flex-direction: column; height: 100%; gap: 10px; padding: 12px; box-sizing: border-box; }
.cm-head { display: flex; align-items: center; gap: 8px; }
.cm-title { font-weight: 600; font-size: 13px; margin: 0; flex: 1; }
.cm-chip { font-size: 11px; color: var(--oc-muted); font-variant-numeric: tabular-nums; }
.cm-body { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 8px; }
.cm-empty { color: var(--oc-muted); font-size: 12px; line-height: 1.5; display: flex; flex-direction: column; gap: 4px; }
.cm-home { flex: 1; min-height: 160px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--oc-muted); font-size: 12px; line-height: 1.6; }
.cm-home strong { color: var(--oc-fg); font-size: 13px; font-weight: 600; }
.cm-list { display: flex; flex-direction: column; gap: 2px; }
.cm-row { display: flex; align-items: baseline; gap: 8px; padding: 6px 8px; border-radius: var(--oc-radius, 6px); cursor: pointer; text-align: start; background: none; border: 0; color: inherit; font: inherit; width: 100%; }
.cm-row:hover { background: var(--oc-hover); }
.cm-name { font-family: var(--oc-mono, monospace); font-size: 12px; }
.cm-meta { color: var(--oc-muted); font-size: 11px; margin-inline-start: auto; }
.cm-kind { color: var(--oc-syntax-type, var(--oc-info)); font-size: 11px; }
.cm-error { color: var(--oc-error-text, var(--oc-error)); font-size: 12px; line-height: 1.5; }
.cm-filters { display: flex; gap: 8px; align-items: flex-end; }
.cm-filters .cm-search { flex: 1; min-width: 0; }
.cm-filters .oc-sdk-select { flex: 0 0 auto; width: 240px; }
.cm-filters .oc-sdk-field-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.cm-toolbar { display: flex; align-items: center; gap: 8px; min-width: 0; }
.cm-toolbar-meta { color: var(--oc-muted); font-family: var(--oc-mono, monospace); font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-canvas { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) minmax(0, 1fr); gap: 26px; align-items: start; padding: 4px 0; }
.cm-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.cm-col-head { font-size: 10.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--oc-muted); }
.cm-wires { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.cm-wires path { fill: none; stroke: var(--oc-border); stroke-width: 1.25; }
.cm-node { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border: 1px solid var(--oc-border); border-radius: var(--oc-radius, 6px); background: var(--oc-bg); color: inherit; font: inherit; text-align: start; cursor: pointer; min-width: 0; box-sizing: border-box; }
button.cm-node:hover { background: var(--oc-hover); }
.cm-node-name { font-family: var(--oc-mono, monospace); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-node-meta { color: var(--oc-muted); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cm-node.is-center { cursor: default; border-color: var(--oc-primary); background: var(--oc-muted-surface, var(--oc-hover)); }
.cm-node.is-center .cm-node-name { font-size: 13px; font-weight: 600; }
.cm-center-wrap { display: flex; justify-content: center; }
.cm-center-wrap .cm-node { flex: 1; }
.cm-canvas-impact { grid-template-columns: minmax(0, 1fr); gap: 20px; }
.cm-groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
.cm-group { display: flex; flex-direction: column; gap: 4px; padding: 6px; border: 1px solid var(--oc-border); border-radius: var(--oc-radius, 6px); background: var(--oc-bg); min-width: 0; }
.cm-group-head { font-family: var(--oc-mono, monospace); font-size: 10.5px; color: var(--oc-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`;
document.head.append(style);

type Copy = Record<keyof typeof COPY.en, string>;
const COPY_BY_LOCALE = new Map<string, Copy>(Object.entries(COPY));
const copyFor = (locale: string): Copy => {
  const key = locale.trim();
  const candidate = COPY_BY_LOCALE.get(key);
  if (candidate) return candidate;
  return COPY_BY_LOCALE.get(key.split('-')[0] ?? '') ?? COPY.en;
};

let locale: Copy = COPY.en;
let directory: string | null = null;
let projects: GuestProject[] = [];
let hits: Hit[] = [];
let selected: Selected | null = null;
let graph: Graph | null = null;
let impact: Impact | null = null;
let view: View = 'calls';
type IndexState = { initialized: boolean; nodeCount: number; fileCount: number; reason: string | null };
type StatusCacheEntry = { state: IndexState; at: number };
const STATUS_TTL_MS = 5 * 60_000;
const statusCache = new Map<string, StatusCacheEntry>();
const statusStorageKey = (dir: string) => `status:${dir}`;
const PROJECTS_STORAGE_KEY = 'projects';
const cachedStatusSchema = z.object({
  initialized: z.boolean(),
  nodeCount: z.number(),
  fileCount: z.number(),
  reason: z.string().nullable(),
  at: z.number(),
});
const cachedProjectsSchema = z.array(z.object({ id: z.string(), name: z.string(), directory: z.string() }));

const saveStatus = (dir: string, state: IndexState) => {
  const entry = { state, at: Date.now() };
  statusCache.set(dir, entry);
  void host.storage.set(statusStorageKey(dir), { ...state, at: entry.at }).catch(() => {});
};

const hydrateStatus = async (dir: string): Promise<StatusCacheEntry | null> => {
  const memory = statusCache.get(dir);
  if (memory) return memory;
  try {
    const parsed = cachedStatusSchema.safeParse(await host.storage.get(statusStorageKey(dir)));
    if (!parsed.success) return null;
    const entry = {
      state: { initialized: parsed.data.initialized, nodeCount: parsed.data.nodeCount, fileCount: parsed.data.fileCount, reason: parsed.data.reason },
      at: parsed.data.at,
    };
    statusCache.set(dir, entry);
    return entry;
  } catch {
    return null;
  }
};

let indexState: IndexState = { initialized: false, nodeCount: 0, fileCount: 0, reason: null };
let errorText: string | null = null;
let busy = false;
let statusLoading = false;
let query = '';

const head = document.createElement('div');
head.className = 'cm-head';
const title = document.createElement('h2');
title.className = 'cm-title';
const chip = document.createElement('span');
chip.className = 'cm-chip';
head.append(title, chip);

const filters = document.createElement('div');
filters.className = 'cm-filters';
const searchSlot = document.createElement('div');
searchSlot.className = 'cm-search';
filters.append(searchSlot);
const tabsSlot = document.createElement('div');
const body = document.createElement('div');
body.className = 'cm-body';
root.append(head, filters, tabsSlot, body);

const search = mountSearchField(searchSlot, {
  value: '',
  placeholder: COPY.en.search,
  onChange: (value) => {
    search.update({ value });
    query = value;
    selected = null;
    graph = null;
    impact = null;
    if (value.trim().length < 2) {
      hits = [];
      render();
      return;
    }
    void loadQuery(value.trim());
  },
});

const refresh = mountButton(head, { label: COPY.en.refresh, variant: 'ghost', size: 'xs', onClick: () => { void loadAll({ force: true }); } });

const tabs = mountTabs(tabsSlot, {
  items: [],
  activeId: view,
  onChange: (id) => {
    view = id === 'impact' ? 'impact' : 'calls';
    render();
  },
});

const answerBody = async (path: string, params: Record<string, string>, at: string | null = directory): Promise<string | null> => {
  if (!at) return null;
  const search = new URLSearchParams({ directory: at, ...params });
  const result = await host.serviceRequest({ method: 'GET', path, query: Object.fromEntries(search) });
  return result.body;
};

const explain = (text: string | null): string | null => {
  if (!text) return null;
  const failure = failureSchema.safeParse(JSON.parse(text));
  return failure.success ? failure.data.error.message : null;
};

const readStatus = async (dir: string): Promise<IndexState | null> => {
  let text: string | null = null;
  try {
    text = await answerBody('/status', {}, dir);
  } catch {
    return null;
  }
  if (!text) return null;
  let parsed;
  try {
    parsed = statusSchema.safeParse(JSON.parse(text));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  return {
    initialized: parsed.data.data.initialized,
    nodeCount: parsed.data.data.nodeCount ?? 0,
    fileCount: parsed.data.data.fileCount ?? 0,
    reason: parsed.data.data.reason ?? null,
  };
};

const loadQuery = async (text: string) => {
  busy = true;
  errorText = null;
  render();
  try {
    const answer = await answerBody('/query', { search: text, limit: '20' });
    const parsed = answer ? querySchema.safeParse(JSON.parse(answer)) : null;
    hits = parsed?.success ? parsed.data.data : [];
    errorText = parsed?.success ? null : explain(answer);
  } catch {
    errorText = locale.failed;
  } finally {
    busy = false;
    render();
  }
};

const loadSymbol = async (pick: Selected) => {
  selected = pick;
  graph = null;
  impact = null;
  busy = true;
  errorText = null;
  render();
  try {
    const [graphBody, impactBody] = await Promise.all([
      answerBody('/graph', { symbol: pick.name }),
      answerBody('/impact', { symbol: pick.name }),
    ]);
    const graphParsed = graphBody ? graphSchema.safeParse(JSON.parse(graphBody)) : null;
    const impactParsed = impactBody ? impactSchema.safeParse(JSON.parse(impactBody)) : null;
    graph = graphParsed?.success ? graphParsed.data.data : null;
    impact = impactParsed?.success ? impactParsed.data.data : null;
    errorText = graphParsed?.success ? null : explain(graphBody);
  } catch {
    errorText = locale.failed;
  } finally {
    busy = false;
    render();
  }
};

const loadAll = async ({ force = false }: { force?: boolean } = {}) => {
  const target = directory;
  const memory = target ? statusCache.get(target) : undefined;
  if (memory) indexState = memory.state;
  statusLoading = !indexState.initialized;
  errorText = null;
  render();
  if (!target) {
    statusLoading = false;
    render();
    return;
  }
  try {
    if (!memory) {
      const cached = await hydrateStatus(target);
      if (target !== directory) return;
      if (cached) {
        indexState = cached.state;
        statusLoading = false;
        render();
      }
    }
    const fresh = force ? null : statusCache.get(target);
    if (fresh && Date.now() - fresh.at < STATUS_TTL_MS) {
      statusLoading = false;
      render();
      if (hits.length > 0 || query.trim().length >= 2) await loadQuery(query.trim());
      return;
    }
    const state = await readStatus(target);
    if (target !== directory) return;
    if (state) {
      indexState = state;
      saveStatus(target, state);
      errorText = null;
    } else {
      errorText = locale.slow;
    }
    if (state && (hits.length > 0 || query.trim().length >= 2)) await loadQuery(query.trim());
  } catch {
    errorText = locale.failed;
  } finally {
    busy = false;
    statusLoading = false;
    render();
  }
};

const samePath = (left: string, right: string) => (
  left.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === right.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
);

const projectSelect = mountSelect(filters, {
  label: COPY.en.project,
  value: null,
  options: [],
  searchable: true,
  placeholder: COPY.en.project,
  onChange: (id) => { switchDirectory(id); },
});

const switchDirectory = (next: string) => {
  if (next === directory) return;
  directory = next;
  hits = [];
  selected = null;
  graph = null;
  impact = null;
  query = '';
  indexState = statusCache.get(next)?.state ?? { initialized: false, nodeCount: 0, fileCount: 0, reason: null };
  search.update({ value: '' });
  render();
  void loadAll();
};

const loadProjects = async () => {
  const cached = await hydrateProjects();
  if (cached.length > 0) {
    projects = cached;
    render();
  }
  try {
    const snapshot = await host.listProjects();
    projects = snapshot.projects;
    void host.storage.set(PROJECTS_STORAGE_KEY, projects).catch(() => {});
  } catch {
    if (cached.length === 0) projects = [];
  }
  const current = directory;
  const match = current ? projects.find((project) => samePath(project.directory, current)) : undefined;
  directory = match?.directory ?? projects[0]?.directory ?? current;
  render();
  void loadAll();
};

const hydrateProjects = async (): Promise<GuestProject[]> => {
  try {
    const parsed = cachedProjectsSchema.safeParse(await host.storage.get(PROJECTS_STORAGE_KEY));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
};

let repaintWires: (() => void) | null = null;
window.addEventListener('resize', () => { repaintWires?.(); });

type Wire = { a: HTMLElement; b: HTMLElement; orientation: 'h' | 'v' };

const edgePoint = (node: HTMLElement, edge: 'left' | 'right' | 'top' | 'bottom') => {
  const x = node.offsetLeft;
  const y = node.offsetTop;
  const width = node.offsetWidth;
  const height = node.offsetHeight;
  if (edge === 'right') return { x: x + width, y: y + height / 2 };
  if (edge === 'left') return { x, y: y + height / 2 };
  if (edge === 'bottom') return { x: x + width / 2, y: y + height };
  return { x: x + width / 2, y };
};

const drawWires = (canvas: HTMLElement, svg: SVGSVGElement, wires: Wire[]) => {
  const width = canvas.offsetWidth;
  const height = canvas.offsetHeight;
  if (width <= 0 || height <= 0) return;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const paths = wires.map(({ a, b, orientation }) => {
    const start = orientation === 'h' ? edgePoint(a, 'right') : edgePoint(a, 'bottom');
    const end = orientation === 'h' ? edgePoint(b, 'left') : edgePoint(b, 'top');
    const path = document.createElementNS(SVG_NS, 'path');
    const bend = orientation === 'h'
      ? `C ${(start.x + end.x) / 2} ${start.y} ${(start.x + end.x) / 2} ${end.y}`
      : `C ${start.x} ${(start.y + end.y) / 2} ${end.x} ${(start.y + end.y) / 2}`;
    path.setAttribute('d', `M ${start.x} ${start.y} ${bend} ${end.x} ${end.y}`);
    return path;
  });
  svg.replaceChildren(...paths);
};

const scheduleWires = (canvas: HTMLElement, svg: SVGSVGElement, wires: Wire[]) => {
  const draw = () => { drawWires(canvas, svg, wires); };
  repaintWires = draw;
  requestAnimationFrame(draw);
};

const wireLayer = (): SVGSVGElement => {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'cm-wires');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
};

const nodeCard = (node: SymbolNode, onPick: (() => void) | null): HTMLElement => {
  const card = document.createElement(onPick ? 'button' : 'div');
  if (card instanceof HTMLButtonElement) card.type = 'button';
  card.className = 'cm-node';
  const name = document.createElement('span');
  name.className = 'cm-node-name';
  name.textContent = node.name;
  const meta = document.createElement('span');
  meta.className = 'cm-node-meta';
  meta.textContent = `${node.kind} · ${node.filePath}${node.startLine ? `:${node.startLine}` : ''}`;
  card.append(name, meta);
  if (onPick) card.addEventListener('click', onPick);
  return card;
};

const centerCard = (pick: Selected): HTMLElement => {
  const card = document.createElement('div');
  card.className = 'cm-node is-center';
  const name = document.createElement('span');
  name.className = 'cm-node-name';
  name.textContent = `${pick.name}${pick.signature ?? ''}`;
  const meta = document.createElement('span');
  meta.className = 'cm-node-meta';
  meta.textContent = `${pick.kind} · ${pick.filePath}${pick.startLine ? `:${pick.startLine}` : ''}`;
  card.append(name, meta);
  return card;
};

const column = (label: string, nodes: SymbolNode[]): HTMLElement => {
  const col = document.createElement('div');
  col.className = 'cm-col';
  const heading = document.createElement('div');
  heading.className = 'cm-col-head';
  heading.textContent = `${label} · ${nodes.length}`;
  col.append(heading);
  if (nodes.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-empty';
    empty.textContent = locale.none;
    col.append(empty);
    return col;
  }
  for (const node of nodes) col.append(nodeCard(node, () => { void loadSymbol(node); }));
  return col;
};

const groupByFile = (nodes: SymbolNode[]): Array<[string, SymbolNode[]]> => {
  const groups = new Map<string, SymbolNode[]>();
  for (const node of nodes) {
    const existing = groups.get(node.filePath);
    if (existing) existing.push(node);
    else groups.set(node.filePath, [node]);
  }
  return [...groups.entries()];
};

const renderCalls = (pick: Selected) => {
  const canvas = document.createElement('div');
  canvas.className = 'cm-canvas';
  const svg = wireLayer();
  const callers = column(locale.callers, graph?.callers ?? []);
  const middle = document.createElement('div');
  middle.className = 'cm-col';
  const middleHead = document.createElement('div');
  middleHead.className = 'cm-col-head';
  middleHead.textContent = locale.focus;
  middle.append(middleHead, centerCard(pick));
  const callees = column(locale.callees, graph?.callees ?? []);
  canvas.append(svg, callers, middle, callees);
  body.append(canvas);
  const center = middle.querySelector<HTMLElement>('.cm-node');
  if (!center) return;
  const callerCards = [...callers.querySelectorAll<HTMLElement>('.cm-node')];
  const calleeCards = [...callees.querySelectorAll<HTMLElement>('.cm-node')];
  scheduleWires(canvas, svg, [
    ...callerCards.map((card) => ({ a: card, b: center, orientation: 'h' as const })),
    ...calleeCards.map((card) => ({ a: center, b: card, orientation: 'h' as const })),
  ]);
};

const renderImpact = (pick: Selected) => {
  const canvas = document.createElement('div');
  canvas.className = 'cm-canvas cm-canvas-impact';
  const svg = wireLayer();
  const middle = document.createElement('div');
  middle.className = 'cm-center-wrap';
  middle.append(centerCard(pick));
  const groupsWrap = document.createElement('div');
  groupsWrap.className = 'cm-groups';
  const affected = (impact?.affected ?? []).filter((node) => node.name !== pick.name);
  if (affected.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-empty';
    empty.textContent = locale.none;
    groupsWrap.append(empty);
  }
  for (const [filePath, nodes] of groupByFile(affected)) {
    const group = document.createElement('div');
    group.className = 'cm-group';
    const heading = document.createElement('div');
    heading.className = 'cm-group-head';
    heading.textContent = `${filePath} · ${nodes.length}`;
    group.append(heading);
    for (const node of nodes) group.append(nodeCard(node, () => { void loadSymbol(node); }));
    groupsWrap.append(group);
  }
  canvas.append(svg, middle, groupsWrap);
  body.append(canvas);
  const center = middle.querySelector<HTMLElement>('.cm-node');
  if (!center) return;
  scheduleWires(canvas, svg, [...groupsWrap.querySelectorAll<HTMLElement>('.cm-group')].map((group) => ({ a: center, b: group, orientation: 'v' as const })));
};

const renderHits = () => {
  if (hits.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'cm-home';
    empty.textContent = query.trim().length >= 2 ? locale.noResults : locale.pick;
    body.append(empty);
    return;
  }
  const list = document.createElement('div');
  list.className = 'cm-list';
  for (const hit of hits) {
    list.append(nodeCard(hit, () => { void loadSymbol(hit); }));
  }
  body.append(list);
};

const renderSelected = () => {
  const pick = selected;
  if (!pick) return;
  const toolbar = document.createElement('div');
  toolbar.className = 'cm-toolbar';
  const back = mountButton(toolbar, {
    label: locale.back,
    variant: 'ghost',
    size: 'xs',
    onClick: () => {
      selected = null;
      graph = null;
      impact = null;
      render();
    },
  });
  back.update({ label: locale.back });
  const meta = document.createElement('span');
  meta.className = 'cm-toolbar-meta';
  meta.textContent = impact ? `${locale.tabImpact} · ${impact.nodeCount} ${locale.symbols} · ${locale.depth} ${impact.depth}` : '';
  toolbar.append(meta);
  body.append(toolbar);
  if (view === 'impact') renderImpact(pick);
  else renderCalls(pick);
};

const tabItems = () => {
  const calls = graph ? graph.callers.length + graph.callees.length : undefined;
  const affected = impact ? impact.nodeCount : undefined;
  return [
    { id: 'calls', label: locale.tabCalls, count: calls },
    { id: 'impact', label: locale.tabImpact, count: affected },
  ];
};

const render = () => {
  title.textContent = locale.title;
  search.update({ placeholder: locale.search });
  refresh.update({ label: locale.refresh });
  tabsSlot.hidden = !selected;
  if (selected) tabs.update({ items: tabItems(), activeId: view });
  const options = projects.map((project) => ({ id: project.directory, label: project.name, hint: project.directory }));
  projectSelect.update({ label: locale.project, placeholder: locale.project, options, value: directory, disabled: options.length === 0 });
  chip.textContent = indexState.initialized
    ? `${indexState.nodeCount} ${locale.symbols} · ${indexState.fileCount} ${locale.files}`
    : statusLoading ? locale.loading : '';
  body.replaceChildren();
  repaintWires = null;
  if (errorText) {
    const error = document.createElement('div');
    error.className = 'cm-error';
    error.textContent = errorText;
    body.append(error);
  }
  if (busy) {
    const loading = document.createElement('div');
    loading.className = 'cm-empty';
    loading.textContent = locale.loading;
    body.append(loading);
    return;
  }
  if (!indexState.initialized) {
    const empty = document.createElement('div');
    empty.className = 'cm-home';
    const lead = document.createElement('strong');
    lead.textContent = locale.noIndex;
    const hint = document.createElement('span');
    hint.textContent = indexState.reason ?? locale.noIndexHint;
    empty.append(lead, hint);
    body.append(empty);
    return;
  }
  if (!selected) {
    renderHits();
    return;
  }
  renderSelected();
};

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  locale = copyFor(context.locale);
  directory = context.directory;
  render();
  void loadProjects();
});
host.onDirectory((next) => {
  const match = projects.find((project) => next !== null && samePath(project.directory, next));
  if (match) switchDirectory(match.directory);
});
render();
