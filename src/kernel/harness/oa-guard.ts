const WECHAT_OA_URL_RE = /https?:\/\/mp\.weixin\.qq\.com\/[^\s"'<>)\]]+/gi;
const MP_HOST_RE = /mp\.weixin\.qq\.com/i;
const ENGINE_WECHAT_RE = /(^|\n)\s*engine:\s*(?:wechat|sogou_wechat)\b/i;
const SOGOU_WECHAT_RE = /\bsogou_wechat\b/i;
const RAW_ARTICLE_RE =
  /(^|\n)\s*engine:\s*(?:wechat|sogou_wechat)\b/i;
const RAW_ARTICLE_META_RE = /公众号[:：][^\n]*\n[\s\S]{0,200}?原文[:：]\s*https?:\/\/mp\.weixin\.qq\.com/i;

export function extractWechatOaUrls(text: string): string[] {
  if (!text) return [];
  const urls = new Set<string>();
  for (const match of text.matchAll(WECHAT_OA_URL_RE)) {
    const url = match[0].replace(/[,.;:!?，。；：！？、）)】」》>'"]+$/, '').trim();
    if (url) urls.add(url);
  }
  return [...urls];
}

export function isWechatOaText(value: unknown): boolean {
  const text = typeof value === 'string' ? value : stringifyUnknown(value);
  if (!text.trim()) return false;
  return MP_HOST_RE.test(text) || ENGINE_WECHAT_RE.test(text) || SOGOU_WECHAT_RE.test(text);
}

export function looksLikeRawWechatArticle(text: string): boolean {
  if (!text) return false;
  return RAW_ARTICLE_RE.test(text) || RAW_ARTICLE_META_RE.test(text) || /^\[微信公众号摘要\]/m.test(text);
}

export function isWechatOaPayload(payload: { answer?: string; data?: unknown } | null | undefined): boolean {
  if (!payload) return false;
  if (isWechatOaText(payload.answer)) return true;
  return isWechatOaText(stringifyUnknown(payload.data));
}

export function isWechatOaTurn(utterance: string, answer: string, data?: unknown): boolean {
  return isWechatOaText(utterance) || isWechatOaText(answer) || isWechatOaText(stringifyUnknown(data));
}

export function stringifyUnknown(value: unknown): string {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}
