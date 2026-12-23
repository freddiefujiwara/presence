import { describe, expect, it } from "vitest";
import {
  DEFAULT_DETAIL,
  DEFAULT_RECEPTION_DURATION,
  RECEPTION_DURATIONS,
  SHARE_DETAIL,
  formatCapturedAt,
  formatDraft,
  formatLocation,
  formatReceptionRemaining,
  isDraft,
  isOpenReception,
  isPast,
  isReceivedLocation,
  presenceButtonDisabled,
  presenceDetailText,
  presenceStatusText,
  receptionRemainingSec,
} from "../../src/domain/presence";

describe("presenceStatusText", () => {
  it("maps every known code to the existing page wording", () => {
    expect(presenceStatusText("disabled")).toBe("位置取得は無効です");
    expect(presenceStatusText("not_armed")).toBe("受付を開いてください");
    expect(presenceStatusText("closed")).toBe("受付は閉じています");
    expect(presenceStatusText("open")).toBe("受付を開いています");
    expect(presenceStatusText("invalid_duration")).toBe(
      "受付時間の選択を確認してください",
    );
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
    expect(presenceStatusText("repeat_halted")).toBe("定期計測は中断しています");
    expect(presenceStatusText("repeat_not_started")).toBe(
      "定期計測は開始できていません",
    );
    expect(presenceStatusText("repeat_owner_only")).toBe(
      "定期計測は本人ログインが必要です",
    );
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

  it("keeps automatic sending stopped when repeat is halted or not started", () => {
    expect(presenceDetailText("repeat_halted")).toBe(
      "自動送信は止まっています。停止してからもう一度お試しください。",
    );
    expect(presenceDetailText("repeat_not_started")).toBe(
      "自動送信は止まっています。停止してからもう一度お試しください。",
    );
  });

  it("explains repeat is owner-only", () => {
    expect(presenceDetailText("repeat_owner_only")).toBe(
      "共有リンクでは受付を開いて1回だけ取得できます。",
    );
  });

  it("explains the disabled state", () => {
    expect(presenceDetailText("disabled")).toBe(
      "現在、メール送信も位置取得も行いません。",
    );
  });

  it("asks to open reception otherwise", () => {
    expect(presenceDetailText("not_armed")).toBe(
      "受付を開いて取得を始めると、受付が終わるまで3分ごとに計測します。",
    );
    expect(presenceDetailText("busy")).toBe(
      "受付を開いて取得を始めると、受付が終わるまで3分ごとに計測します。",
    );
  });

  it("states the explicit-request rule as the default detail", () => {
    expect(DEFAULT_DETAIL).toBe(
      "受付を開いている間、3分ごとに概略位置を計測して記録します。",
    );
    expect(SHARE_DETAIL).toBe(
      "共有リンクでは定期計測は開始できません。受付を開いて1回だけ取得できます。",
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

describe("reception durations", () => {
  it("offers 15/30/60 minutes and 2/4 hours, 15 by default", () => {
    expect(RECEPTION_DURATIONS).toEqual([15, 30, 60, 120, 240]);
    expect(DEFAULT_RECEPTION_DURATION).toBe(15);
  });
});

describe("receptionRemainingSec / isOpenReception", () => {
  const now = Date.parse("2026-12-21T00:00:00.000Z");

  it("derives whole seconds from the expiry, rounding up", () => {
    expect(receptionRemainingSec("2026-12-21T00:15:00.000Z", now)).toBe(900);
    expect(receptionRemainingSec("2026-12-21T00:00:00.500Z", now)).toBe(1);
    expect(receptionRemainingSec("2026-12-21T02:00:00.000Z", now)).toBe(7200);
  });

  it("reads past and invalid expiries as zero", () => {
    expect(receptionRemainingSec("2026-12-20T23:59:59.000Z", now)).toBe(0);
    expect(receptionRemainingSec("not-a-date", now)).toBe(0);
    expect(receptionRemainingSec(undefined, now)).toBe(0);
  });

  it("defaults to the current time", () => {
    expect(receptionRemainingSec("2999-01-01T00:00:00.000Z")).toBeGreaterThan(0);
    expect(receptionRemainingSec("2000-01-01T00:00:00.000Z")).toBe(0);
  });

  it("accepts only a well-formed open response", () => {
    const open = {
      code: "open",
      active: true,
      expiresAt: "2026-12-21T00:15:00.000Z",
      remainingSec: 900,
    };
    expect(isOpenReception(open, now)).toBe(true);
    expect(isOpenReception({ ...open, code: "closed" }, now)).toBe(false);
    expect(isOpenReception({ ...open, active: false }, now)).toBe(false);
    expect(
      isOpenReception({ ...open, expiresAt: "2026-12-20T23:00:00.000Z" }, now),
    ).toBe(false);
    expect(isOpenReception({ ...open, expiresAt: "not-a-date" }, now)).toBe(
      false,
    );
    expect(isOpenReception(null, now)).toBe(false);
    expect(isOpenReception(undefined, now)).toBe(false);
  });

  it("defaults the open check to the current time", () => {
    expect(
      isOpenReception({
        code: "open",
        active: true,
        expiresAt: "2999-01-01T00:00:00.000Z",
      }),
    ).toBe(true);
  });
});

describe("formatReceptionRemaining", () => {
  it("formats hours, minutes, and seconds", () => {
    expect(formatReceptionRemaining(7200)).toBe("残り 2時間0分0秒");
    expect(formatReceptionRemaining(7199)).toBe("残り 1時間59分59秒");
    expect(formatReceptionRemaining(900)).toBe("残り 15分0秒");
    expect(formatReceptionRemaining(899)).toBe("残り 14分59秒");
    expect(formatReceptionRemaining(59)).toBe("残り 59秒");
    expect(formatReceptionRemaining(0)).toBe("残り 0秒");
    expect(formatReceptionRemaining(-5)).toBe("残り 0秒");
  });
});
