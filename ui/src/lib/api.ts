export const API_BASE = 'http://127.0.0.1:17865';

export interface EvidenceItem {
  grade: 'direct' | 'aggregate' | 'inferred' | 'none';
  label: string;
  ref?: string;
  quote?: string;
  count?: number;
}

export interface KernelResponse {
  route: 'fast' | 'kernel' | 'model' | 'fallback';
  capabilityId: string | null;
  notes?: string[];
  aborted?: boolean;
  result: {
    answer: string;
    data?: unknown;
    evidence: EvidenceItem[];
    confidence: number;
    elapsedMs?: number;
    limits?: {
      gaps?: string[];
      freshness?: string;
      caveats?: string[];
    };
  };
}

export type StreamEvent =
  | { type: 'status'; message: string }
  | { type: 'recall'; items: RecallItem[] }
  | { type: 'tool_start'; toolId: string; toolName: string; message: string }
  | { type: 'tool_done'; toolId: string; toolName: string; data?: unknown }
  | { type: 'delta'; text: string }
  | { type: 'done'; response: KernelResponse }
  | { type: 'error'; message: string };

export type RecallFilter = { refId: string; reason: 'stale' | 'irrelevant'; at: number };
export interface RecallItem {
  source: string;
  refId: string;
  date: string;
  question: string;
  stale: boolean;
}

export type AskIntent = 'free' | 'oa' | 'mem' | 'trip' | 'files';

export interface StickyNote {
  id: string;
  title: string;
  content: string;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  alwaysOnTop: boolean;
  color: 'cream' | 'white' | 'sage';
  createdAt: number;
  updatedAt: number;
}

export interface ProviderConfig {
  name: string;
  baseURL: string;
  model: string;
  fallbacks?: string[];
  apiKey?: string;
  apiKeyMasked?: string;
  hasKey?: boolean;
  keepExistingKey?: boolean;
  requiresKey?: boolean;
  timeoutMs?: number;
  vision?: boolean;
  visionEffective?: boolean;
  note?: string;
}

export interface McpServerStatus {
  id: string;
  name: string;
  command: string;
  args: string[];
  enabled: boolean;
  connected: boolean;
  error?: string;
  tools: Array<{ name: string; description: string }>;
}

export interface LbmSearchHit {
  refId: string;
  drawer: string;
  source: string;
  snippet: string;
}

export interface ScheduleItem {
  id: string;
  name: string;
  cron: string;
  prompt: string;
  enabled: boolean;
}

export interface SkillItem {
  id: string;
  name: string;
  description: string;
  triggers: string[];
  enabled: boolean;
  body: string;
  builtIn?: boolean;
  filePath?: string;
}

export interface DshSearchKeyEntry {
  key:
    | 'EXA_API_KEY'
    | 'TAVILY_API_KEY'
    | 'ANYSEARCH_API_KEY'
    | 'APIFY_API_TOKEN'
    | 'JINA_API_KEY'
    | 'GITHUB_TOKEN'
    | 'SEARXNG_URL'
    | 'SOGOU_WECHAT_COOKIE';
  engine: 'exa' | 'tavily' | 'anysearch' | 'apify' | 'jina' | 'github' | 'searxng' | 'sogou_wechat';
  label: string;
  note: string;
  hasKey: boolean;
  masked: string;
  keyless?: boolean;
}

export type GearSlot = 'aura' | 'hat' | 'glasses' | 'top' | 'bottom' | 'accessory' | 'pet';

export interface GearCatalogItem {
  slot: GearSlot;
  id: string;
  label: string;
  vibe: string;
}

export interface ProfileTrait {
  id: string;
  text: string;
  category: 'style' | 'habit' | 'goal' | 'avoid';
  locked?: boolean;
  addedAt: string;
}

export type AvatarStyle = 'avataaars' | 'pixel-art' | 'notionists' | 'adventurer';

export interface AvatarConfig {
  style?: AvatarStyle;
  seed?: string;
  aura: string;
  hat: string;
  glasses: string;
  top: string;
  bottom: string;
  accessory: string;
  pet: string;
  mood: 'happy' | 'focused' | 'curious' | 'chill';
}

export interface MasterProfile {
  version: number;
  level: number;
  stageLabel: string;
  nickname: string;
  title: string;
  summary: string;
  traits: ProfileTrait[];
  interests: Array<{ topic: string; weight: number }>;
  avatar: AvatarConfig;
  unlockedGear: Array<{ slot: GearSlot; id: string; reason: string; unlockedAt: string }>;
  history: Array<{
    version: number;
    at: string;
    trigger: 'init' | 'manual' | 'auto-18:00';
    summary: string;
    newlyUnlocked: string[];
  }>;
  autoUpdateEnabled: boolean;
  autoUpdateHour: number;
  lastAutoUpdateDate?: string;
  updatedAt: string;
}

export interface LbmSpaceOverview {
  available: boolean;
  globalFolder: string;
  rawTree: string;
  nodes: Array<{ name: string; count?: number; depth: number; drawer?: string }>;
  briefText: string;
}

export interface FolderBookmark {
  id: string;
  label: string;
  path: string;
  kind: 'lbm' | 'system' | 'custom';
}

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  ext: string;
  mtimeMs: number;
}

export interface PlannedMove {
  id: string;
  fromRel: string;
  toRel: string;
  action: 'move' | 'rename';
  reason: string;
}

export interface OrganizePlan {
  baseDir: string;
  scannedFiles: number;
  summary: string;
  namingRule: string;
  recommendedFolders: Array<{ name: string; purpose: string }>;
  moves: PlannedMove[];
}

export interface UndoBatch {
  id: string;
  at: string;
  baseDir: string;
  items: Array<{ from: string; to: string }>;
  undone?: boolean;
}

export interface WechatArticleMeta {
  id: string;
  title: string;
  account: string;
  publishedAt: string;
  url: string;
  digest: string;
  tags: string[];
  fetchedAt: string;
  syncedToLbm: boolean;
  charCount: number;
  fetchStatus?: 'ok' | 'failed';
  fetchError?: string;
}

export interface WechatArticleFull extends WechatArticleMeta {
  markdown: string;
}

export interface WechatSearchHit {
  title: string;
  url: string;
  snippet: string;
  engine: string;
}

export interface WechatBridgeConfig {
  sourceId: string;
  dbRoot: string;
  scope: string;
  mode: string;
  lbmBin: string;
  cleanupOldSnapshots: boolean;
  privacy: {
    allowChats: string[];
    allowAllChats: boolean;
    denyChats: string[];
    syncFavorites: boolean;
    syncPending: boolean;
    syncMoments: boolean;
    historyLimitPerChat: number;
    favoritesLimit: number;
    pendingSince: string;
    redactSensitive: boolean;
  };
  images: {
    enabled: boolean;
    strategy: 'A' | 'B';
    mediaDir: string;
    maxEdge: number;
    webpQuality: number;
    minOcrChars: number;
    limitPerChat: number;
  };
}

export interface WechatStandardEvent {
  id: string;
  chatId?: string;
  date: string;
  time: string;
  chat: string;
  sender: string;
  kind: string;
  summary: string;
  body?: string;
  items?: string[];
  url?: string;
  ocrText?: string;
  mediaPath?: string;
}

export interface WechatChatGroupSummary {
  chat: string;
  chatId?: string;
  chatType: 'group' | 'private' | 'favorite' | 'pending';
  count: number;
  lastTime: string;
  preview: string;
  topSenders: Array<{ name: string; count: number }>;
  kinds: Record<string, number>;
  items: WechatStandardEvent[];
}

export interface WechatStructuredDay {
  date: string;
  totalEvents: number;
  chats: WechatChatGroupSummary[];
}

export interface WechatSessionItem {
  id: string;
  name: string;
  chatType: 'group' | 'private' | 'official_account' | 'folded';
  unreadCount?: number;
  lastTime?: string;
}

export interface WechatDailyReportStats {
  messageCount: number;
  uniqueSenders: number;
  peakHour?: string;
  topSenders: Array<{ name: string; count: number }>;
  hotWords: string[];
  domains: string[];
}

export type LbmArchiveStatus = 'archived' | 'failed' | 'pending';

export interface WechatReportFailure {
  target: string;
  chatName: string;
  chatId?: string;
  error: string;
}

export interface WechatDailyReport {
  id: string;
  date: string;
  chatId?: string;
  chatName?: string;
  title: string;
  markdown: string;
  eventsCount: number;
  sourceSummary?: string;
  targetChats?: string[];
  stats?: WechatDailyReportStats;
  createdAt: string;
  syncedToLbm: boolean;
  lbmArchiveStatus?: LbmArchiveStatus;
  lbmArchiveError?: string;
}

export interface WechatToolQuote {
  sender: string;
  chat: string;
  date: string;
  text: string;
}

export interface WechatToolEntry {
  id: string;
  name: string;
  category: string;
  mentions: number;
  uniqueSenders: number;
  chats: string[];
  dates: string[];
  lastSeen: string;
  urls: string[];
  summary: string;
  communityVerdict: string;
  quotes: WechatToolQuote[];
}

export interface WechatToolRadarSnapshot {
  updatedAt: string;
  totalEventsScanned: number;
  totalDaysScanned: number;
  items: WechatToolEntry[];
}

export interface ScheduleRunRecord {
  id: string;
  scheduleId: string;
  name: string;
  cron: string;
  ranAt: string;
  status: 'ok' | 'error';
  summary: string;
  fullAnswer: string;
  trigger: 'auto' | 'manual';
}

export interface WechatVaultStatusResponse {
  installed: boolean;
  bridgeDir: string;
  python?: string;
  zstandard?: boolean;
  pillow?: boolean;
  vaultCliReady?: boolean;
  lbmReady?: boolean;
  latestSnapshot?: string | null;
  lastSyncAt?: string | null;
  totalSynced?: number;
  totalImagesArchived?: number;
  todayEventsCount?: number;
  config?: WechatBridgeConfig;
  todayEvents: WechatStandardEvent[];
  structuredDay?: WechatStructuredDay;
  reports: WechatDailyReport[];
  tools?: WechatToolRadarSnapshot;
  error?: string;
}

export interface DshSearchConfigView {
  configPath: string;
  order: string[];
  keys: DshSearchKeyEntry[];
}

export interface ExtrasConfigView {
  qweatherHasKey: boolean;
  qweatherKeyMasked: string;
  qweatherHost: string;
  newsnowBaseUrl: string;
  amapHasKey: boolean;
  amapKeyMasked: string;
}

export interface DailyDigestItem {
  id: string;
  date: string;
  time: string;
  question: string;
  shortSummary: string;
  answer: string;
  route: string;
  createdAt: number;
  hasImage?: boolean;
  imageName?: string;
}

export interface PendingDigestArchiveSummary {
  id: string;
  date: string;
  count: number;
  attempts: number;
  lastError?: string;
  lastAttemptAt?: number;
}

export type StopCategory = 'sight' | 'food' | 'hotel' | 'shop' | 'transport';

export interface TripStop {
  id: string;
  time: string;
  name: string;
  category: StopCategory;
  duration: string;
  transitToNext?: string;
  costEstimate: number;
  tip: string;
  mapUrl: string;
  done?: boolean;
}

export interface TripDay {
  day: number;
  title: string;
  subtitle: string;
  stops: TripStop[];
}

export interface TripPlan {
  id: string;
  destination: string;
  daysCount: number;
  budget: number;
  companions: string;
  style: string;
  summary: string;
  weatherOverview: string;
  amapEnriched: boolean;
  budgetBreakdown: {
    lodging: number;
    food: number;
    transport: number;
    tickets: number;
  };
  wishlist: TripStop[];
  days: TripDay[];
  packingChecklist: Array<{ id: string; text: string; done: boolean }>;
  pitfalls: string[];
  createdAt: string;
  updatedAt: string;
  syncedToLbm?: boolean;
  lbmArchiveStatus?: LbmArchiveStatus;
  lbmArchiveError?: string;
}

export interface AmapPoi {
  name: string;
  address: string;
  city: string;
  location: string;
  type: string;
  rating?: string;
  cost?: string;
  mapUrl: string;
}

export interface AmapRouteResult {
  originName: string;
  destName: string;
  distanceKm: number;
  durationMin: number;
  taxiCost?: number;
  mode: 'driving' | 'walking';
  navUrl: string;
}

export interface StatusResponse {
  llmConfigured: boolean;
  llmModel: string | null;
  llmBaseURL: string | null;
  llmLabel?: string | null;
  llmProviders?: Array<{ name: string; baseURL: string; model: string; fallbacks?: string[]; vision?: boolean }>;
  visionSupported?: boolean;
  visionModel?: string | null;
  capabilities: Array<{ id: string; name: string; description: string }>;
  mcpServers: McpServerStatus[];
  lbm: { available: boolean; summary: string };
  notesCount: number;
  skillsCount?: number;
  wechatCount?: number;
  wechatReportCount?: number;
  tripsCount?: number;
  todayDigestsCount?: number;
  profileLevel?: number;
}

export interface DedupedEvidence {
  label: string;
  count: number;
  ref?: string;
}

/** Merge duplicate evidence labels into `label (×N)` so source pills stay clean and readable. */
export function dedupeEvidence(items: EvidenceItem[] | undefined): DedupedEvidence[] {
  if (!items || items.length === 0) return [];
  const map = new Map<string, DedupedEvidence>();
  for (const it of items) {
    const raw = (it.label || '').trim();
    if (!raw) continue;
    const prev = map.get(raw);
    if (prev) {
      prev.count += 1;
      if (!prev.ref && it.ref) prev.ref = it.ref;
    } else {
      map.set(raw, { label: raw, count: 1, ref: it.ref });
    }
  }
  return [...map.values()];
}

export interface LiveCardPayload {
  id: string;
  question: string;
  answer: string;
  streaming?: boolean;
  statusText?: string;
  structuredData?: unknown;
  reportPath?: string;
  route: string;
  confidence: number;
  elapsedMs?: number;
  evidence: EvidenceItem[];
  createdAt: number;
}

/** Extract primary weather/news structured data & optional reportPath from Kernel response data. */
export function extractStructuredData(raw: unknown): { data?: Record<string, unknown>; reportPath?: string } {
  if (!raw) return {};
  const list = Array.isArray(raw)
    ? raw.map((x) => (x && typeof x === 'object' && 'data' in x ? (x as { data: unknown }).data : x))
    : [raw];

  let picked: Record<string, unknown> | undefined;
  let reportPath: string | undefined;

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.reportPath === 'string' && obj.reportPath) {
      reportPath = obj.reportPath;
    }
    if (obj.kind === 'weather' || obj.kind === 'news' || 'current' in obj || 'groups' in obj) {
      picked = obj;
    }
  }
  return { data: picked, reportPath };
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export interface HarnessConfig {
  hotWindowTurns: 0 | 2;
  autoRecall: boolean;
  autoRecallLimit: number;
  autoStash: boolean;
  stashThresholdChars: number;
  autoArchive: boolean;
}

export const api = {
  health: () => req<{ ok: boolean }>('/api/health'),
  status: () => req<StatusResponse>('/api/status'),
  getHarnessConfig: () =>
    req<{ config: HarnessConfig; lbm: { available: boolean; summary: string }; mode: string }>(
      '/api/harness/config',
    ),
  saveHarnessConfig: (patch: Partial<HarnessConfig>) =>
    req<{ ok: boolean; config: HarnessConfig }>('/api/harness/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  openExternal: (target: string) =>
    req<{ ok: boolean; error?: string }>('/api/host/open', {
      method: 'POST',
      body: JSON.stringify({ target }),
    }),
  ask: (
    utterance: string,
    contextText?: string,
    images?: string[],
    imageName?: string,
    intent?: AskIntent,
  ) =>
    req<KernelResponse>('/api/ask', {
      method: 'POST',
      body: JSON.stringify({ utterance, contextText, images, imageName, intent }),
    }),
  /** True SSE streaming endpoint powering OpenBot Island status + streaming Live Card & Workbench. */
  async askStream(
    utterance: string,
    contextText: string | undefined,
    onEvent: (ev: StreamEvent) => void,
    media?: { images?: string[]; imageName?: string; intent?: AskIntent; signal?: AbortSignal; source?: 'island' | 'workbench' },
    intent?: AskIntent,
  ): Promise<KernelResponse | null> {
    const resolvedIntent = intent ?? media?.intent;
    const res = await fetch(`${API_BASE}/api/ask/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        utterance,
        contextText,
        images: media?.images,
        imageName: media?.imageName,
        intent: resolvedIntent,
        source: media?.source,
      }),
      signal: media?.signal,
    });
    if (!res.ok || !res.body) {
      const txt = await res.text().catch(() => '');
      throw new Error(txt || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let finalResp: KernelResponse | null = null;

    const flushBlock = (block: string) => {
      for (const line of block.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim();
        if (!raw) continue;
        try {
          const ev = JSON.parse(raw) as StreamEvent;
          if (ev.type === 'done') finalResp = ev.response;
          onEvent(ev);
        } catch {
          /* ignore malformed chunk */
        }
      }
    };

    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buf += decoder.decode();
        if (buf.trim()) flushBlock(buf.trim());
        break;
      }
      buf += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let sep: number;
      while ((sep = buf.indexOf('\n\n')) !== -1) {
        const block = buf.slice(0, sep).trim();
        buf = buf.slice(sep + 2);
        if (block) flushBlock(block);
      }
    }
    return finalResp;
  },
  getConfig: () => req<{ version: number; providers: ProviderConfig[] }>('/api/config'),
  saveConfig: (providers: ProviderConfig[]) =>
    req<{ ok: boolean }>('/api/config', {
      method: 'POST',
      body: JSON.stringify({ providers }),
    }),
  switchActiveModel: (baseURL: string, model: string) =>
    req<{ ok: boolean; status: StatusResponse }>('/api/config/active-model', {
      method: 'POST',
      body: JSON.stringify({ baseURL, model }),
    }),
  testProvider: (payload: {
    baseURL: string;
    model: string;
    apiKey?: string;
    name?: string;
    useSavedForBaseURL?: boolean;
  }) =>
    req<{ ok: boolean; detail: string; model?: string; latencyMs?: number }>('/api/config/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  discoverProviders: () =>
    req<{ discovered: ProviderConfig[] }>('/api/config/discover', { method: 'POST' }),
  listNotes: () => req<{ notes: StickyNote[] }>('/api/notes'),
  getNote: (id: string) => req<{ note: StickyNote }>(`/api/notes/${encodeURIComponent(id)}`),
  createNote: (partial: Partial<StickyNote>) =>
    req<{ note: StickyNote }>('/api/notes', {
      method: 'POST',
      body: JSON.stringify(partial),
    }),
  updateNote: (
    id: string,
    patch: Partial<StickyNote> & { syncLbm?: boolean },
    opts?: { keepalive?: boolean },
  ) =>
    req<{ note: StickyNote }>(`/api/notes/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
      keepalive: opts?.keepalive,
    }),
  deleteNote: (id: string) =>
    req<{ ok: boolean }>(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getMcp: () => req<{ servers: McpServerStatus[]; config: { version: number; servers: unknown[] } }>('/api/mcp'),
  saveMcp: (servers: unknown[]) =>
    req<{ ok: boolean; servers: McpServerStatus[] }>('/api/mcp', {
      method: 'POST',
      body: JSON.stringify({ version: 1, servers }),
    }),
  lbmSearch: (q: string, limit = 12) =>
    req<{ hits: LbmSearchHit[] }>(`/api/lbm/search?q=${encodeURIComponent(q)}&limit=${limit}`),
  lbmIngest: (text: string, ns?: 'notes' | 'chat' | 'stash' | 'kb') =>
    req<{ ok: boolean; output: string }>('/api/lbm/ingest', {
      method: 'POST',
      body: JSON.stringify({ text, ns }),
    }),
  recallDetail: (refId: string) =>
    req<{ ok: boolean; text: string }>(`/api/recall/detail?refId=${encodeURIComponent(refId)}`),
  recallFilters: () => req<{items: RecallFilter[]}>('/api/recall/filters'),
  filterRecall: (refId: string, reason: RecallFilter['reason'] | null) =>
    req<{items: RecallFilter[]}>(reason ? '/api/recall/dismiss' : '/api/recall/restore', {
      method: 'POST', body: JSON.stringify({refId, reason}),
    }),
  getSchedules: () => req<{ items: ScheduleItem[] }>('/api/schedules'),
  saveSchedules: (items: ScheduleItem[]) =>
    req<{ ok: boolean; items: ScheduleItem[] }>('/api/schedules', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  getScheduleRuns: () => req<{ items: ScheduleRunRecord[] }>('/api/schedules/runs'),
  runScheduleNow: (id: string) =>
    req<{ ok: boolean; run: ScheduleRunRecord; items: ScheduleRunRecord[] }>(
      `/api/schedules/${encodeURIComponent(id)}/run`,
      { method: 'POST' },
    ),
  listSkills: () => req<{ skills: SkillItem[]; skillsDir: string }>('/api/skills'),
  saveSkill: (payload: {
    id?: string;
    name: string;
    description: string;
    triggers: string[];
    enabled: boolean;
    body: string;
  }) =>
    req<{ ok: boolean; skill: SkillItem; skills: SkillItem[] }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteSkill: (id: string) =>
    req<{ ok: boolean; skills: SkillItem[] }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  getDshSearchConfig: () => req<DshSearchConfigView>('/api/dsh-search/config'),
  saveDshSearchConfig: (payload: {
    keys: Record<string, string | null>;
    order: string[];
  }) =>
    req<{ ok: boolean; config: DshSearchConfigView; mcpServers: McpServerStatus[] }>(
      '/api/dsh-search/config',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  getExtras: () => req<ExtrasConfigView>('/api/extras'),
  saveExtras: (payload: {
    qweatherApiKey?: string | null;
    keepQweatherKey?: boolean;
    qweatherHost?: string;
    newsnowBaseUrl?: string;
    amapApiKey?: string | null;
    keepAmapKey?: boolean;
  }) =>
    req<{ ok: boolean; extras: ExtrasConfigView }>('/api/extras', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  // Daily Valuable Search Digests
  getTodayDigests: () =>
    req<{
      date: string;
      items: DailyDigestItem[];
      pendingArchives: PendingDigestArchiveSummary[];
    }>('/api/digests/today'),
  archiveClearDigests: () =>
    req<{ ok: boolean; count: number; output: string; pendingCount: number }>(
      '/api/digests/archive-clear',
      {
        method: 'POST',
      },
    ),
  retryPendingDigests: () =>
    req<{
      ok: boolean;
      archivedBatches: number;
      archivedItems: number;
      remainingBatches: number;
      error?: string;
      date: string;
      items: DailyDigestItem[];
      pendingArchives: PendingDigestArchiveSummary[];
    }>('/api/digests/retry-pending', {
      method: 'POST',
    }),
  deleteDigest: (id: string) =>
    req<{
      ok: boolean;
      date: string;
      items: DailyDigestItem[];
      pendingArchives?: PendingDigestArchiveSummary[];
    }>(`/api/digests/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // Travel Kanban Board & Free Amap Map
  listTrips: () => req<{ items: TripPlan[] }>('/api/travel/trips'),
  generateTrip: (payload: {
    destination: string;
    daysCount: number;
    budget: number;
    companions: string;
    style: string;
  }) =>
    req<{ ok: boolean; trip: TripPlan; items: TripPlan[] }>('/api/travel/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateTrip: (id: string, patch: Partial<TripPlan>) =>
    req<{ ok: boolean; trip: TripPlan; items: TripPlan[] }>(
      `/api/travel/trips/${encodeURIComponent(id)}`,
      {
        method: 'PUT',
        body: JSON.stringify(patch),
      },
    ),
  deleteTrip: (id: string) =>
    req<{ ok: boolean; items: TripPlan[] }>(`/api/travel/trips/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  exportTripHtml: (id: string) =>
    req<{ ok: boolean; path: string }>(`/api/travel/trips/${encodeURIComponent(id)}/export`, {
      method: 'POST',
    }),
  amapPoi: (query: string, city?: string) =>
    req<{ ok: boolean; pois: AmapPoi[]; missingKey?: boolean; error?: string }>('/api/amap/poi', {
      method: 'POST',
      body: JSON.stringify({ query, city }),
    }),
  amapRoute: (origin: string, destination: string, city?: string, mode: 'driving' | 'walking' = 'driving') =>
    req<{ ok: boolean; route?: AmapRouteResult; missingKey?: boolean; error?: string }>(
      '/api/amap/route',
      {
        method: 'POST',
        body: JSON.stringify({ origin, destination, city, mode }),
      },
    ),
  // Master Persona & Avatar
  getProfile: () => req<{ profile: MasterProfile; catalog: GearCatalogItem[] }>('/api/profile'),
  patchProfile: (patch: Omit<Partial<MasterProfile>, 'avatar'> & { avatar?: Partial<AvatarConfig> }) =>
    req<{ ok: boolean; profile: MasterProfile }>('/api/profile', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  evolveProfile: (trigger: 'init' | 'manual' = 'manual') =>
    req<{ ok: boolean; profile: MasterProfile; newlyUnlocked: string[]; note: string }>(
      '/api/profile/evolve',
      {
        method: 'POST',
        body: JSON.stringify({ trigger }),
      },
    ),
  // LBM Space & Safe Office File Organizer
  getLbmSpace: () => req<LbmSpaceOverview>('/api/lbm/space'),
  getBookmarks: () => req<{ items: FolderBookmark[]; lbmFolder: string }>('/api/fs/bookmarks'),
  saveBookmarks: (items: FolderBookmark[]) =>
    req<{ ok: boolean; items: FolderBookmark[] }>('/api/fs/bookmarks', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  listDir: (dirPath: string) =>
    req<{ path: string; parent: string | null; entries: FsEntry[] }>(
      `/api/fs/list?path=${encodeURIComponent(dirPath)}`,
    ),
  analyzeDir: (dirPath: string) =>
    req<{ ok: boolean; plan: OrganizePlan }>('/api/fs/analyze', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath }),
    }),
  applyMoves: (baseDir: string, moves: Array<{ fromRel: string; toRel: string }>) =>
    req<{
      ok: boolean;
      moved: number;
      failed: Array<{ fromRel: string; error: string }>;
      batch: UndoBatch | null;
    }>('/api/fs/apply', {
      method: 'POST',
      body: JSON.stringify({ baseDir, moves }),
    }),
  getUndoBatches: () => req<{ batches: UndoBatch[] }>('/api/fs/undo'),
  undoMoves: (batchId?: string) =>
    req<{ ok: boolean; restored: number; message: string }>('/api/fs/undo', {
      method: 'POST',
      body: JSON.stringify({ batchId }),
    }),
  linkDirToLbm: (dirPath: string) =>
    req<{ ok: boolean; output: string }>('/api/fs/link-lbm', {
      method: 'POST',
      body: JSON.stringify({ path: dirPath }),
    }),
  // WeChat Official Account Reader
  listWechatArticles: () => req<{ items: WechatArticleMeta[] }>('/api/wechat/articles'),
  getWechatArticle: (id: string) =>
    req<{ article: WechatArticleFull }>(`/api/wechat/articles/${encodeURIComponent(id)}`),
  deleteWechatArticle: (id: string) =>
    req<{ ok: boolean; items: WechatArticleMeta[] }>(
      `/api/wechat/articles/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
  searchWechat: (query: string) =>
    req<{ ok: boolean; engine: string; hits: WechatSearchHit[]; note?: string }>(
      '/api/wechat/search',
      {
        method: 'POST',
        body: JSON.stringify({ query }),
      },
    ),
  fetchWechatArticle: (url: string) =>
    req<{ ok: boolean; article: WechatArticleFull; items: WechatArticleMeta[] }>(
      '/api/wechat/fetch',
      {
        method: 'POST',
        body: JSON.stringify({ url }),
      },
    ),
  syncWechatToLbm: (id: string) =>
    req<{ ok: boolean; output: string; items: WechatArticleMeta[] }>(
      `/api/wechat/articles/${encodeURIComponent(id)}/sync-lbm`,
      { method: 'POST' },
    ),
  reformatWechatArticle: (id: string) =>
    req<{ ok: boolean; changed: boolean; article?: WechatArticleFull; items: WechatArticleMeta[]; error?: string }>(
      `/api/wechat/articles/${encodeURIComponent(id)}/reformat`,
      { method: 'POST' },
    ),
  // WeChat Local Vault & Daily Report
  getWechatVaultStatus: () => req<WechatVaultStatusResponse>('/api/wechat-vault/status'),
  listWechatSessions: (limit = 120) =>
    req<{ ok: boolean; sessions: WechatSessionItem[]; error?: string }>(
      `/api/wechat-vault/sessions?limit=${limit}`,
    ),
  discoverWechatAccounts: (dbRoot?: string) =>
    req<{
      ok: boolean;
      stdout: string;
      stderr: string;
      data?: {
        accounts?: Array<{
          source_id?: string;
          chat_databases?: number;
          account_dir?: string;
          db_root?: string;
          last_active?: string;
        }>;
        weixin_processes?: number[];
        memory_read?: boolean;
      };
    }>('/api/wechat-vault/discover', {
      method: 'POST',
      body: JSON.stringify(typeof dbRoot === 'string' ? { dbRoot } : {}),
    }),
  saveWechatVaultConfig: (patch: Partial<WechatBridgeConfig>) =>
    req<{ ok: boolean; config?: WechatBridgeConfig; error?: string }>('/api/wechat-vault/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  syncWechatVault: (opts?: { dryRun?: boolean; skipCapture?: boolean }) =>
    req<{ ok: boolean; stats?: Record<string, number>; error?: string }>('/api/wechat-vault/sync', {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
  generateWechatReport: (opts?: { date?: string; targetChats?: string[] } | string) => {
    const payload = typeof opts === 'string' ? { date: opts } : (opts ?? {});
    return req<{
      ok: boolean;
      report: WechatDailyReport;
      generated?: WechatDailyReport[];
      failed?: WechatReportFailure[];
      skipped?: string[];
      reports: WechatDailyReport[];
      tools?: WechatToolRadarSnapshot;
    }>(
      '/api/wechat-vault/report/generate',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },
  getWechatTools: () =>
    req<{ ok: boolean; tools: WechatToolRadarSnapshot }>('/api/wechat-vault/tools'),
  refreshWechatTools: (opts?: { enrich?: boolean; chatFilter?: string[] }) =>
    req<{ ok: boolean; tools: WechatToolRadarSnapshot }>('/api/wechat-vault/tools/refresh', {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),
  deleteWechatReport: (id: string) =>
    req<{ ok: boolean; reports: WechatDailyReport[] }>(
      `/api/wechat-vault/reports/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),
};

// ── Tauri v2 Safe Runtime Bridge ─────────────────────────────────

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export async function tauriInvoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T | null> {
  if (!isTauri()) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

export async function tauriListen<T = unknown>(
  event: string,
  handler: (payload: T) => void,
): Promise<() => void> {
  if (!isTauri()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const unlisten = await listen<T>(event, (ev) => handler(ev.payload));
  return unlisten;
}
