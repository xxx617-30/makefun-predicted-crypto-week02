// Pluggable venue adapter. The strategy never talks to the network itself;
// it asks an adapter for account/positions/prices and hands it orders.
//
// Safety posture (this repo is built before any account exists):
//   * default is MockAdapter / dry-run -- no network, no key, no orders;
//   * PredictedAdapter is only constructed when the operator explicitly
//     sets LIVE=1 *and* provides CT_API_KEY via the environment;
//   * no secret is ever read from a file in this repo or written to disk.

export interface AccountView {
  equity: number;
}

export interface PositionView {
  symbol: string;
  qty: number;
  qtyText: string;
}

export interface OrderRequest {
  client_order_id: string;
  symbol: string;
  asset_class: 'crypto';
  side: 'buy' | 'sell';
  type: 'market';
  notional?: string; // buys: USD amount
  qty?: string; // sells: coin quantity
  time_in_force: 'gtc';
}

export interface OrderAck {
  orderId: string;
  status: string;
  clientOrderId: string;
}

export interface VenueAdapter {
  readonly name: string;
  getAccount(): Promise<AccountView>;
  getPositions(): Promise<PositionView[]>;
  /** Latest price per symbol; symbols without a price are simply absent. */
  getPrices(symbols: string[]): Promise<Map<string, number>>;
  placeOrder(order: OrderRequest): Promise<OrderAck>;
}

/** Deterministic synthetic venue for dry-runs and tests. No network. */
export class MockAdapter implements VenueAdapter {
  readonly name = 'mock';
  equity: number;
  private positions = new Map<string, number>();
  private prices: Map<string, number>;
  readonly placed: OrderRequest[] = [];

  constructor(equity = 10_000, prices: Record<string, number> = {}) {
    this.equity = equity;
    this.prices = new Map(Object.entries(prices));
  }

  setPrice(symbol: string, price: number): void {
    this.prices.set(symbol, price);
  }

  async getAccount(): Promise<AccountView> {
    return { equity: this.equity };
  }

  async getPositions(): Promise<PositionView[]> {
    return [...this.positions.entries()].map(([symbol, qty]) => ({
      symbol,
      qty,
      qtyText: qty.toFixed(6),
    }));
  }

  async getPrices(symbols: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const s of symbols) {
      const p = this.prices.get(s);
      if (p !== undefined && p > 0) out.set(s, p);
    }
    return out;
  }

  async placeOrder(order: OrderRequest): Promise<OrderAck> {
    const price = this.prices.get(order.symbol);
    if (!price) throw new Error(`mock: no price for ${order.symbol}`);
    const held = this.positions.get(order.symbol) ?? 0;
    if (order.side === 'buy') {
      const qty = Number(order.notional ?? '0') / price;
      this.positions.set(order.symbol, held + qty);
    } else {
      const qty = Math.min(held, Number(order.qty ?? '0'));
      this.positions.set(order.symbol, held - qty);
    }
    this.placed.push(order);
    return {
      orderId: `mock-${this.placed.length}`,
      status: 'accepted',
      clientOrderId: order.client_order_id,
    };
  }
}

/**
 * predicted.gg HTTP adapter (paper-trading venue for this bounty).
 * Wire format per the official starter kit: GET /v1/account,
 * GET /v1/positions, POST /v1/orders with asset_class "crypto" and
 * time_in_force "gtc", Bearer auth. The venue serves no market prices,
 * so prices come from Kraken's public ticker (no key) unless the operator
 * supplies REFERENCE_PRICES. Only constructed in explicit LIVE mode.
 */
export class PredictedAdapter implements VenueAdapter {
  readonly name = 'predicted.gg';
  private baseUrl: string;
  private apiKey: string;
  private referencePrices: Map<string, number>;

  constructor(baseUrl: string, apiKey: string, referencePrices = new Map<string, number>()) {
    if (!apiKey) throw new Error('CT_API_KEY is required for the live adapter');
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.referencePrices = referencePrices;
  }

  private async api(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      signal: AbortSignal.timeout(30_000),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
        ...(init.headers ?? {}),
      },
    });
    const body = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 400)}`);
    return JSON.parse(body) as unknown;
  }

  async getAccount(): Promise<AccountView> {
    const doc = (await this.api('/v1/account')) as { equity?: unknown };
    const equity = Number(doc.equity ?? 0);
    if (!Number.isFinite(equity) || equity <= 0) throw new Error('account equity unavailable');
    return { equity };
  }

  async getPositions(): Promise<PositionView[]> {
    const doc = (await this.api('/v1/positions')) as {
      items?: Array<{ symbol?: unknown; qty?: unknown }>;
    };
    return (doc.items ?? []).map((p) => ({
      symbol: String(p.symbol),
      qty: Number(p.qty ?? 0),
      qtyText: String(p.qty ?? '0'),
    }));
  }

  async getPrices(symbols: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const s of symbols) {
      const ref = this.referencePrices.get(s);
      if (ref !== undefined && ref > 0) out.set(s, ref);
    }
    const missing = symbols.filter((s) => !out.has(s) && /^[A-Z0-9]+-USD$/.test(s));
    if (missing.length === 0) return out;
    // Kraken public ticker, mid of best bid/ask. assetVersion=1 makes Kraken
    // answer under plain pair names (BTC/USD) instead of XXBTZUSD.
    const query = missing.map((s) => s.replace('-', '/')).join(',');
    const res = await fetch(`https://api.kraken.com/0/public/Ticker?assetVersion=1&pair=${query}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Kraken ticker HTTP ${res.status}`);
    const doc = (await res.json()) as {
      result?: Record<string, { a?: string[]; b?: string[] }>;
      error?: string[];
    };
    if (!doc.result) throw new Error(`Kraken: ${(doc.error ?? []).join(', ') || 'no result'}`);
    for (const symbol of missing) {
      const ticker = doc.result[symbol.replace('-', '/')];
      const ask = Number(ticker?.a?.[0]);
      const bid = Number(ticker?.b?.[0]);
      if (ask > 0 && bid > 0) out.set(symbol, (ask + bid) / 2);
    }
    return out;
  }

  async placeOrder(order: OrderRequest): Promise<OrderAck> {
    const doc = (await this.api('/v1/orders', {
      method: 'POST',
      body: JSON.stringify(order),
    })) as { order?: { id?: string; status?: string }; receipt?: { order_id?: string } };
    return {
      orderId: doc.receipt?.order_id ?? doc.order?.id ?? '',
      status: doc.order?.status ?? 'accepted',
      clientOrderId: order.client_order_id,
    };
  }
}

export function parseReferencePrices(raw: string | undefined): Map<string, number> {
  const out = new Map<string, number>();
  if (!raw?.trim()) return out;
  const text = raw.trim();
  if (text.startsWith('{')) {
    for (const [k, v] of Object.entries(JSON.parse(text) as Record<string, unknown>)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) out.set(k.trim(), n);
    }
    return out;
  }
  for (const pair of text.split(',')) {
    const [sym, val] = pair.split('=');
    const n = Number(val);
    if (sym?.trim() && Number.isFinite(n) && n > 0) out.set(sym.trim(), n);
  }
  return out;
}
