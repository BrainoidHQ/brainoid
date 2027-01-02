/** 会費のBrainoid Plusで、何が増えるか。freeの付くものは、会費を払っていないときの量。 */
export interface PlusOffer {
  /** 1か月の会費（円、税込み）。 */
  yen: number;
  /** 画像と録音を合わせて、入れておける大きさ（GB）。 */
  gb: number;
  freeGb: number;
  /** ノートの前の版を残す日数。 */
  historyDays: number;
  freeHistoryDays: number;
  /** 議事録にする録音や動画の、1つの大きさ（MB）。録音を預からないサーバーならnull。 */
  recordings: { mb: number; freeMb: number } | null;
}

/** 申し込みの画面にも、クーポンの説明にも、同じ言葉で出す。 */
export const plusBenefits = (offer: PlusOffer): string[] => [
  `画像や録音を合計${offer.gb}GBまで保存できます（無料プランは${offer.freeGb}GB）`,
  `自分のプロジェクトのノートの履歴が${daysText(offer.historyDays)}間残ります（無料プランは${daysText(offer.freeHistoryDays)}間）`,
  ...(offer.recordings
    ? [
        `1件${megabytesText(offer.recordings.mb)}までの録音や動画から議事録を作成できます（無料プランは${megabytesText(offer.recordings.freeMb)}）`,
      ]
    : []),
];

/** 例：30日、1年 */
export const daysText = (days: number) => (days % 365 ? `${days}日` : `${days / 365}年`);

/** 例：200MB、2GB */
export const megabytesText = (megabytes: number) =>
  megabytes < 1024 ? `${megabytes}MB` : `${Math.round((megabytes / 1024) * 10) / 10}GB`;
