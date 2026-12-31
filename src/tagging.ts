// Order tagging: every race order carries client_order_id mf1.<commit8>.<n>
// so make.fun can attribute fills to the submitted commit. The sequence
// starts at epoch seconds so a restarted bot never reuses an id (the venue
// refuses reused client_order_ids), and the >=80% tagged-share gate is met
// by construction: this tagger is the only way the bot mints an order id.

const COMMIT8_RE = /^[0-9a-f]{8}$/;
export const TAG_RE = /^mf1\.[0-9a-f]{8}\.[0-9]+$/;

export class OrderTagger {
  private seq: number;
  readonly commit8: string;

  constructor(commit8: string, startSeq?: number) {
    const normalized = commit8.trim().toLowerCase();
    if (!COMMIT8_RE.test(normalized)) {
      throw new Error('RACE_COMMIT8 must be the first 8 hex chars of the submitted commit SHA');
    }
    this.commit8 = normalized;
    this.seq = startSeq ?? Math.floor(Date.now() / 1000);
  }

  next(): string {
    this.seq += 1;
    return `mf1.${this.commit8}.${this.seq}`;
  }
}

export function isRaceTag(id: string): boolean {
  return TAG_RE.test(id);
}
