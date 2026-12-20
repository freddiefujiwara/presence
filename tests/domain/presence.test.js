import { describe, expect, it } from "vitest";
import {
  formatCapturedAt,
  formatDraft,
  formatLocation,
  isDraft,
  isPast,
  isReceivedLocation,
  presenceButtonDisabled,
  presenceDetailText,
  presenceStatusText,
} from "../../src/domain/presence";

describe("presenceStatusText", () => {
  it("maps every known code to the existing page wording", () => {
    expect(presenceStatusText("disabled")).toBe("位置取得は無効です");
    expect(presenceStatusText("not_armed")).toBe("1回分の許可を待っています");
    expect(presenceStatusText("off")).toBe("iPhoneの共有モードがオフです");
    expect(presenceStatusText("busy")).toBe("別の依頼が処理中です");
    expect(presenceStatusText("unavailable")).toBe("接続を確認してください");
    expect(presenceStatusText("approve")).toBe("下書きを確認し直してください");
    expect(presenceStatusText("send_unknown")).toBe(
      "メール送信を確認できませんでした",
    );
    expect(presenceStatusText("unexpected")).toBe(
      "有効な位置データを受け取れませんでした",
    );
    expect(presenceStatusText("save_failed")).toBe(
      "位置は受信しましたが、シートへの記録を確認できませんでした",
    );
    expect(presenceStatusText("expired")).toBe("返信の期限が切れました");
  });

  it("falls back to unavailable for unknown codes", () => {
    expect(presenceStatusText("something-else")).toBe("接続を確認してください");
    expect(presenceStatusText(undefined)).toBe("接続を確認してください");
  });
});

describe("presenceDetailText", () => {
  it("never resends automatically after send_unknown", () => {
    expect(presenceDetailText("send_unknown")).toBe("自動では再送しません。");
  });

  it("explains the disabled state", () => {
    expect(presenceDetailText("disabled")).toBe(
      "現在、メール送信も位置取得も行いません。",
    );
  });

  it("asks for a one-shot arming otherwise", () => {
    expect(presenceDetailText("not_armed")).toBe(
      "新しい依頼には1回分の許可が必要です。",
    );
    expect(presenceDetailText("busy")).toBe(
      "新しい依頼には1回分の許可が必要です。",
    );
  });
});

describe("presenceButtonDisabled", () => {
  it("disables only for disabled and unavailable", () => {
    expect(presenceButtonDisabled("disabled")).toBe(true);
    expect(presenceButtonDisabled("unavailable")).toBe(true);
    expect(presenceButtonDisabled("not_armed")).toBe(false);
    expect(presenceButtonDisabled("off")).toBe(false);
    expect(presenceButtonDisabled("busy")).toBe(false);
  });
});

describe("isDraft / formatDraft", () => {
  const draft = {
    from: "owner@example.com",
    to: "recipient@example.com",
    subject: "Presence-Location: dummy",
    body: "dummy body",
  };

  it("accepts a complete draft", () => {
    expect(isDraft(draft)).toBe(true);
  });

  it("rejects incomplete drafts and code responses", () => {
    expect(isDraft(null)).toBe(false);
    expect(isDraft(undefined)).toBe(false);
    expect(isDraft({ code: "not_armed" })).toBe(false);
    expect(isDraft({ ...draft, to: "" })).toBe(false);
    expect(isDraft({ ...draft, from: 1 })).toBe(false);
    expect(isDraft({ ...draft, subject: null })).toBe(false);
    expect(isDraft({ ...draft, body: undefined })).toBe(false);
  });

  it("renders the draft as plain text", () => {
    expect(formatDraft(draft)).toBe(
      "差出人: owner@example.com\n宛先: recipient@example.com\n" +
        "件名: Presence-Location: dummy\n\ndummy body",
    );
  });
});

describe("isReceivedLocation / formatLocation", () => {
  const received = {
    code: "received",
    latitude: "35.123",
    longitude: "139.123",
    capturedAt: "2026-12-21T05:00:00.000Z",
  };

  it("accepts a plausible coarse location", () => {
    expect(isReceivedLocation(received)).toBe(true);
    expect(
      isReceivedLocation({ ...received, latitude: -35.123, longitude: -139.123 }),
    ).toBe(true);
  });

  it("rejects other codes and implausible values", () => {
    expect(isReceivedLocation(null)).toBe(false);
    expect(isReceivedLocation({ code: "waiting" })).toBe(false);
    expect(isReceivedLocation({ ...received, latitude: "north" })).toBe(false);
    expect(isReceivedLocation({ ...received, longitude: undefined })).toBe(false);
    expect(isReceivedLocation({ ...received, latitude: "91.000" })).toBe(false);
    expect(isReceivedLocation({ ...received, longitude: "181.000" })).toBe(false);
    expect(
      isReceivedLocation({ ...received, latitude: "0.000", longitude: "0.000" }),
    ).toBe(false);
    expect(isReceivedLocation({ ...received, capturedAt: "not-a-date" })).toBe(
      false,
    );
  });

  it("formats the coarse location", () => {
    expect(formatLocation("35.123", "139.123")).toBe(
      "緯度 35.123° ／ 経度 139.123°",
    );
  });
});

describe("formatCapturedAt", () => {
  it("renders the capture time in Japan time", () => {
    expect(formatCapturedAt("2026-12-21T05:00:09.000Z")).toBe(
      "取得時刻：14:00:09（日本時間）",
    );
  });
});

describe("isPast", () => {
  const now = Date.parse("2026-12-21T00:00:00.000Z");

  it("is true once the expiry has passed", () => {
    expect(isPast("2026-12-20T23:59:59.000Z", now)).toBe(true);
    expect(isPast("2026-12-21T00:00:00.000Z", now)).toBe(true);
  });

  it("is false before the expiry and for unknown expiries", () => {
    expect(isPast("2026-12-21T00:00:01.000Z", now)).toBe(false);
    expect(isPast("", now)).toBe(false);
    expect(isPast("not-a-date", now)).toBe(false);
    expect(isPast(undefined, now)).toBe(false);
  });

  it("defaults to the current time", () => {
    expect(isPast("2000-01-01T00:00:00.000Z")).toBe(true);
    expect(isPast("2999-01-01T00:00:00.000Z")).toBe(false);
  });
});
