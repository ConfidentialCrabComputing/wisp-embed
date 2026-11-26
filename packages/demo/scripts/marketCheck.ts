/* Self-check of Northbook's rules, without a model: tsx scripts/marketCheck.ts */
import assert from "node:assert/strict";
import { averageSeries, candlesOf, drawLevels, fillOrder, getMarket, knownSymbol, lastPrice, marketSnapshot, quoteOrder, resetMarket, setAlert, showChart, showScenario, tick } from "../src/exchange/market.js";

resetMarket();
assert.equal(knownSymbol(" helx "), "HELX");
assert.throws(() => knownSymbol("AAPL"), /no instrument "AAPL".*HELX, ORCA/);
assert.equal(candlesOf("HELX").length, 132);
assert.deepEqual(candlesOf("HELX"), (resetMarket(), candlesOf("HELX")), "history is the same on every load");
assert.equal(averageSeries([{ open: 1, high: 1, low: 1, close: 2 }, { open: 1, high: 1, low: 1, close: 4 }, { open: 1, high: 1, low: 1, close: 6 }], 2).join(), ",3,5");

// The chart
showChart("QNTM", "1M", [20, 50]);
assert.deepEqual([getMarket().symbol, getMarket().range, getMarket().averages], ["QNTM", "1M", [20, 50]]);
drawLevels("VOLT", [{ price: 80, label: "floor", kind: "support" }]);
assert.equal(getMarket().symbol, "VOLT", "drawing opens the chart");
assert.throws(() => drawLevels("VOLT", []), /between 1 and 6/);
assert.throws(() => showScenario("VOLT", { label: "x", points: [{ sessionsAhead: 31, price: 90 }] }), /1 and 30/);
showScenario("VOLT", { label: "up", points: [{ sessionsAhead: 10, price: 95 }, { sessionsAhead: 5, price: 90 }] });
assert.deepEqual(getMarket().scenarios.VOLT?.points.map((point) => point.sessionsAhead), [5, 10], "points are put in order");
assert.equal((marketSnapshot("VOLT").detail as { last30Closes: number[] }).last30Closes.length, 30);

// The account
const price = lastPrice("VOLT");
assert.throws(() => quoteOrder({ symbol: "VOLT", side: "buy", quantity: 1_000_000 }), /Not enough cash/);
assert.throws(() => quoteOrder({ symbol: "VOLT", side: "sell", quantity: 1 }), /holds 0 VOLT/);
assert.throws(() => quoteOrder({ symbol: "VOLT", side: "buy", quantity: 1.5 }), /whole number/);
fillOrder({ symbol: "VOLT", side: "buy", quantity: 10 });
assert.equal(getMarket().cash, Math.round((25_000 - 10 * price) * 100) / 100);
assert.deepEqual(getMarket().positions.VOLT, { quantity: 10, averagePrice: price });
fillOrder({ symbol: "VOLT", side: "sell", quantity: 10 });
assert.equal(getMarket().positions.VOLT, undefined, "a sold-out position is gone");
assert.equal(getMarket().cash, 25_000);

// Alerts
assert.throws(() => setAlert("VOLT", "above", price - 1), /already above/);
setAlert("VOLT", "above", price * 1.0001);
tick(() => 1);
assert.equal(getMarket().alerts[0]?.triggered, true);
assert.match(getMarket().notices[0] ?? "", /Alert: VOLT is above/);

console.log("northbook market: ok");
