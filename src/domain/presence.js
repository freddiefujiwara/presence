/**
 * Wording and validation for the owner-only location reception.
 * Reception is opened on this page for 15/30/60 minutes or
 * 2/4 hours; opening it alone neither fetches a location nor sends
 * mail. Once a measurement is requested, it repeats every
 * 3 minutes while reception stays open.
 */

export const PRESENCE_MESSAGES = {
  disabled: "位置取得は無効です",
  not_armed: "受付を開いてください",
  closed: "受付は閉じています",
  open: "受付を開いています",
  invalid_duration: "受付時間の選択を確認してください",
  off: "iPhoneの共有モードがオフです",
  busy: "別の依頼が処理中です",
  unavailable: "接続を確認してください",
  approve: "下書きを確認し直してください",
  send_unknown: "メール送信を確認できませんでした",
  repeat_halted: "定期計測は中断しています",
  repeat_not_started: "定期計測は開始できていません",
  repeat_owner_only: "定期計測は本人ログインが必要です",
  unexpected: "有効な位置データを受け取れませんでした",
  save_failed: "位置は受信しましたが、シートへの記録を確認できませんでした",
  expired: "返信の期限が切れました",
};

export const DEFAULT_DETAIL =
  "受付を開いている間、3分ごとに概略位置を計測して記録します。";

/** Detail line for a share (magic-link) session: no repeat. */
export const SHARE_DETAIL =
  "共有リンクでは定期計測は開始できません。受付を開いて1回だけ取得できます。";

/** Reception durations the owner can choose, in minutes. */
export const RECEPTION_DURATIONS = [15, 30, 60, 120, 240];
/** Interval between repeated measurements while reception is open. */
export const MEASURE_INTERVAL_MS = 3 * 60 * 1000;
export const DEFAULT_RECEPTION_DURATION = 15;

/** Status line for a result code; unknown codes read as unavailable. */
export function presenceStatusText(code) {
  return PRESENCE_MESSAGES[code] ?? PRESENCE_MESSAGES.unavailable;
}

/** Detail line shown under the status for a result code. */
export function presenceDetailText(code) {
  if (code === "send_unknown") {
    return "自動では再送しません。";
  }
  if (code === "repeat_halted" || code === "repeat_not_started") {
    return "自動送信は止まっています。停止してからもう一度お試しください。";
  }
  if (code === "repeat_owner_only") {
    return "共有リンクでは受付を開いて1回だけ取得できます。";
  }
  if (code === "disabled") {
    return "現在、メール送信も位置取得も行いません。";
  }
  return "受付を開いて取得を始めると、受付が終わるまで3分ごとに計測します。";
}

/**
 * Whether the request button stays disabled for a result code alone.
 * The store also disables it whenever reception is closed, so a tap
 * can never look like it did nothing: the reason stays on screen and
 * reception can be opened in place. Other codes (off, busy, ...)
 * leave it enabled for a retry while reception is open.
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

/**
 * Whole seconds left until an ISO expiry, derived from the expiry
 * itself (not the server's remainingSec snapshot). Invalid or past
 * expiries read as 0.
 */
export function receptionRemainingSec(expiresAt, nowMs = Date.now()) {
  const expiresMs = Date.parse(expiresAt);
  if (Number.isNaN(expiresMs)) {
    return 0;
  }
  return Math.max(0, Math.ceil((expiresMs - nowMs) / 1000));
}

/**
 * True when a reception response really says reception is open:
 * the open code, the active flag, and a future expiry to count
 * down from. Anything else fails closed.
 */
export function isOpenReception(value, nowMs = Date.now()) {
  return Boolean(
    value &&
      value.code === "open" &&
      value.active === true &&
      receptionRemainingSec(value.expiresAt, nowMs) > 0,
  );
}

/** "残り 14分59秒" / "残り 1時間59分59秒" / "残り 59秒" / "残り 0秒". */
export function formatReceptionRemaining(remainingSec) {
  const total = Math.max(0, Math.floor(remainingSec));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `残り ${hours}時間${minutes}分${seconds}秒`;
  }
  if (minutes > 0) {
    return `残り ${minutes}分${seconds}秒`;
  }
  return `残り ${seconds}秒`;
}
