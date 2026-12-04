/* Northbook, a made-up trading terminal. Its buttons call the same functions of market.ts that the assistant's tools call. */
import { useEffect } from "react";
import type { CSSProperties, ReactNode } from "react";
import { homeURL } from "../site.js";
import { averageColors, Chart } from "./chart.js";
import { usd } from "./exchangeCase.js";
import { averageLengths, clearDrawings, dayChange, dismissNotice, instruments, lastPrice, portfolio, ranges, removeAlert, showChart, tick, useMarket } from "./market.js";
import type { Market } from "./market.js";

const tickMs = 2000;
const noticeMs = 7000;

function classes(base: string, on: boolean, extra: string): string {
  if (on) {
    return `${base} ${extra}`;
  }
  return base;
}

function signed(percent: number): string {
  if (percent > 0) {
    return `+${percent.toFixed(2)}%`;
  }
  return `${percent.toFixed(2)}%`;
}

function Change({ percent }: { percent: number }) {
  return <span className={classes("change", percent < 0, "down")}>{signed(percent)}</span>;
}

function toggled(averages: number[], length: number): number[] {
  if (averages.includes(length)) {
    return averages.filter((candidate) => candidate !== length);
  }
  return [...averages, length];
}

function Watchlist({ market }: { market: Market }) {
  return (
    <aside className="nbWatch">
      <h2>Watchlist</h2>
      {instruments.map((instrument) => (
        <button type="button" key={instrument.symbol} className={classes("watchRow", instrument.symbol === market.symbol, "on")} onClick={() => showChart(instrument.symbol)}>
          <span className="watchMark" />
          <span className="watchPair grow">
            <span className="watchSymbol">{instrument.symbol}</span>
            <span className="watchName">{instrument.name}</span>
          </span>
          <span className="watchPair end">
            <span className="watchPrice">{lastPrice(instrument.symbol).toFixed(2)}</span>
            <Change percent={dayChange(instrument.symbol)} />
          </span>
        </button>
      ))}
      <div className="nbNote">
        <p>A made-up exchange for a Wisp Embed demo. Prices are generated in this page; nothing here is real.</p>
        <a href={homeURL}>← All demos</a>
      </div>
    </aside>
  );
}

interface AccountView {
  cash: number;
  total: number;
  positions: { symbol: string; quantity: number; averagePrice: number; price: number; profit: number; profitPercent: number }[];
}

function Account({ market, account }: { market: Market; account: AccountView }) {
  return (
    <div className="nbBelow">
      <section>
        <h2>Positions</h2>
        <table>
          <tbody>
            {account.positions.map((position) => (
              <tr key={position.symbol}>
                <th>{position.symbol}</th>
                <td>
                  {position.quantity} × {position.averagePrice.toFixed(2)}
                </td>
                <td className={classes("num", position.profit < 0, "down")}>{usd(position.profit)}</td>
                <td>
                  <Change percent={position.profitPercent} />
                </td>
              </tr>
            ))}
            <tr>
              <th>Cash</th>
              <td />
              <td className="num">{usd(account.cash)}</td>
              <td />
            </tr>
          </tbody>
        </table>
      </section>
      <section>
        <h2>Alerts</h2>
        {market.alerts.length === 0 && <p className="empty">None. Ask the assistant to set one.</p>}
        {market.alerts.map((alert) => (
          <div key={alert.id} className={classes("listRow", alert.triggered, "fired")}>
            <span>
              {alert.symbol} {alert.direction} {alert.price.toFixed(2)}
            </span>
            <button type="button" aria-label="Remove the alert" onClick={() => removeAlert(alert.id)}>
              ×
            </button>
          </div>
        ))}
      </section>
      <section>
        <h2>Orders filled</h2>
        {market.fills.length === 0 && <p className="empty">None yet.</p>}
        {market.fills.map((fill) => (
          <div key={fill.id} className="listRow">
            <span>
              {fill.side} {fill.quantity} {fill.symbol}
            </span>
            <span className="num">{fill.price.toFixed(2)}</span>
          </div>
        ))}
      </section>
    </div>
  );
}

export function ExchangeApp({ chat }: { chat: ReactNode }) {
  const market = useMarket();
  const account = portfolio() as unknown as AccountView;
  const instrument = instruments.find((candidate) => candidate.symbol === market.symbol);
  const drawings = Object.keys(market.levels).length + Object.keys(market.scenarios).length;
  const notice = market.notices[0];

  useEffect(() => {
    const timer = setInterval(() => tick(), tickMs);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!notice) {
      return undefined;
    }
    const timer = setTimeout(dismissNotice, noticeMs);
    return () => clearTimeout(timer);
  }, [notice]);

  return (
    <div className="nb">
      <header className="nbTop">
        <span className="nbBrand">
          <svg className="nbMark" viewBox="0 0 16 16" aria-hidden="true">
            <rect width="16" height="16" rx="3" />
            <path d="M4 12V4l8 8V4" />
          </svg>
          Northbook
        </span>
        <span className="nbLive">
          <span className="nbLiveDot" />
          market open
        </span>
        <span className="nbTotal">
          Account <strong>{usd(account.total)}</strong>
        </span>
      </header>
      <Watchlist market={market} />
      <main className="nbMain">
        <div className="nbChartHead">
          <div className="nbQuote">
            <span className="nbSymbol">{market.symbol}</span>
            <span className="nbName">{instrument?.name}</span>
            <span className="nbPrice">{lastPrice(market.symbol).toFixed(2)}</span>
            <Change percent={dayChange(market.symbol)} />
          </div>
          <div className="nbControls">
            <div className="nbRange">
              {ranges.map((range) => (
                <button type="button" key={range} className={classes("segment", range === market.range, "on")} onClick={() => showChart(market.symbol, range)}>
                  {range}
                </button>
              ))}
            </div>
            <div className="nbAverages">
              {averageLengths.map((length) => (
                <button
                  type="button"
                  key={length}
                  className={classes("chip", market.averages.includes(length), "on")}
                  style={{ "--ma": averageColors[length] } as CSSProperties}
                  onClick={() => showChart(market.symbol, undefined, toggled(market.averages, length))}
                >
                  <span className="chipSwatch" />
                  MA {length}
                </button>
              ))}
              {drawings > 0 && (
                <button type="button" className="chip drawn" onClick={() => clearDrawings()}>
                  Clear the assistant's drawings
                </button>
              )}
            </div>
          </div>
        </div>
        <Chart market={market} />
        <Account market={market} account={account} />
      </main>
      <aside className="nbChat">{chat}</aside>
      {notice && (
        <button type="button" className="nbNotice" onClick={dismissNotice}>
          {notice}
        </button>
      )}
    </div>
  );
}
