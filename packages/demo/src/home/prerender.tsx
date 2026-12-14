/*
 * The main page as HTML, drawn at build time: scripts/buildSite.ts puts it
 * into index.html, so a reader that runs no script (a search engine, a link
 * preview) gets the page's text. It draws what main.tsx draws first, every
 * case, so React takes the HTML over in the browser without redrawing it.
 */
import { renderToString } from "react-dom/server";
import { cases } from "../cases.js";
import { Home } from "./homePage.js";

export const html = renderToString(<Home available={cases} />);
