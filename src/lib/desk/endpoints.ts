/** Live HTTP paths the desk is allowed to call. There is no withdraw and no transfer. */
export const LIVE_PATHS = [
  "/v5/market/time",
  "/v5/market/tickers",
  "/v5/market/orderbook",
  "/v5/market/kline",
  "/v5/market/recent-trade",
  "/v5/user/query-api",
  "/v5/account/wallet-balance",
  "/v5/order/create",
  "/v5/order/cancel-all",
  "/openApi/swap/v2/server/time",
  "/openApi/swap/v2/quote/ticker",
  "/openApi/swap/v2/quote/depth",
  "/openApi/swap/v2/quote/trades",
  "/openApi/swap/v2/quote/premiumIndex",
  "/openApi/swap/v2/quote/contracts",
  "/openApi/swap/v3/quote/klines",
  "/openApi/swap/v2/user/balance",
  "/openApi/swap/v2/user/positions",
  "/openApi/swap/v2/trade/order",
  "/openApi/swap/v2/trade/allOpenOrders",
] as const;

export function hasWithdrawPath(paths: readonly string[]): boolean {
  return paths.some((p) => /withdraw|transfer/i.test(p));
}
