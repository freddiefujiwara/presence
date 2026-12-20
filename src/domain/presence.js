/**
 * Wording and validation for the owner-only one-time location request.
 * The Japanese strings follow the page that used to be served by
 * presence-gas itself (PRESENCE_OWNER_PAGE_).
 */

export const PRESENCE_MESSAGES = {
  disabled: "位置取得は無効です",
  not_armed: "1回分の許可を待っています",
  off: "iPhoneの共有モードがオフです",
  busy: "別の依頼が処理中です",
  unavailable: "接続を確認してください",
  approve: "下書きを確認し直してください",
  send_unknown: "メール送信を確認できませんでした",
  unexpected: "有効な位置データを受け取れませんでした",
  save_failed: "位置は受信しましたが、シートへの記録を確認できませんでした",
  expired: "返信の期限が切れました",
};

export const DEFAULT_DETAIL =
  "iPhoneで許可した場合のみ、概略位置と取得時刻を表示します。";

/** Status line for a result code; unknown codes read as unavailable. */
export function presenceStatusText(code) {
  return PRESENCE_MESSAGES[code] ?? PRESENCE_MESSAGES.unavailable;
}

/** Detail line shown under the status for a result code. */
export function presenceDetailText(code) {
  if (code === "send_unknown") {
    return "自動では再送しません。";
  }
  if (code === "disabled") {
    return "現在、メール送信も位置取得も行いません。";
  }
  return "新しい依頼には1回分の許可が必要です。";
}

/**
 * Whether the request button stays disabled for a result code. Other
 * codes (not_armed, off, busy, ...) leave it enabled so the owner can
 * retry once the one-shot arming window is open.
 */
export function presenceButtonDisabled(code) {
  return code === "disabled" || code === "unavailable";
}

/** True when a draft response carries the four mail fields as strings. */
export function isDraft(value) {
  return Boolean(
    value &&
      typeof value.from === "string" &&
      typeof value.to === "string" &&
      value.to &&
      typeof value.subject === "string" &&
      typeof value.body === "string",
  );
}

/** Plain-text rendering of the mail draft for the review dialog. */
export function formatDraft(draft) {
  return `差出人: ${draft.from}\n宛先: ${draft.to}\n件名: ${draft.subject}\n\n${draft.body}`;
}

/** True when a received result carries a plausible coarse location. */
export function isReceivedLocation(value) {
  if (!value || value.code !== "received") {
    return false;
  }
  const latitude = Number(value.latitude);
  const longitude = Number(value.longitude);
  return (
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180 &&
    !(latitude === 0 && longitude === 0) &&
    Number.isFinite(Date.parse(value.capturedAt))
  );
}

/** "緯度 35.123° ／ 経度 139.123°" from the API's coarse values. */
export function formatLocation(latitude, longitude) {
  return `緯度 ${latitude}° ／ 経度 ${longitude}°`;
}

/** Capture time in Japan time, e.g. "取得時刻：14:05:09（日本時間）". */
export function formatCapturedAt(capturedAt) {
  const time = new Date(capturedAt).toLocaleTimeString("ja-JP", {
    timeZone: "Asia/Tokyo",
  });
  return `取得時刻：${time}（日本時間）`;
}

/** True when an ISO expiry time is set and has passed. */
export function isPast(expiresAt, nowMs = Date.now()) {
  const expiresMs = Date.parse(expiresAt);
  return !Number.isNaN(expiresMs) && expiresMs <= nowMs;
}
