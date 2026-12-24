import { textColorOn } from "@usewisp/embed-protocol/accentColor";
import type { CornerName } from "@usewisp/embed-protocol/themes";
import type { LauncherConfig } from "../shared/launcherConfig.js";

const corners: Record<CornerName, { card: number; bubble: number; pill: number; field: number; send: number }> = {
  rounded: { card: 20, bubble: 16, pill: 18, field: 26, send: 99 },
  rounder: { card: 24, bubble: 20, pill: 22, field: 26, send: 99 },
  soft: { card: 14, bubble: 10, pill: 12, field: 26, send: 99 },
  sharp: { card: 9, bubble: 5, pill: 7, field: 5, send: 5 },
};

const rules = `
:host{font-family:inherit;--lift:0px;--frame-height:408px;--shadow:0 2px 6px rgba(17,17,24,.06),0 4px 12px rgba(17,17,24,.15);--deep:0 2px 6px rgba(17,17,24,.06),0 12px 36px -5px rgba(17,17,24,.24);--soft:color-mix(in srgb,var(--ink) 66%,var(--paper));--line:color-mix(in srgb,var(--ink) 13%,var(--paper));--low:calc(var(--y) + var(--lift) + env(safe-area-inset-bottom,0px))}
*{box-sizing:border-box}
i{font-style:normal}
button{margin:0;padding:0;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}
button:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
.icon{fill:none;flex:none;width:18px;height:18px}
.line{stroke:currentColor;stroke-linecap:round;stroke-linejoin:round}
.filled{fill:currentColor}
.entry{color:var(--ink);font-size:14px;line-height:20px}
.launcher{position:fixed;z-index:2147483000;bottom:var(--low);right:var(--x);display:flex;align-items:center;justify-content:center;gap:8px;min-width:56px;height:56px;padding:0 15.5px;border-radius:99px;background:var(--accent);color:var(--on-accent);box-shadow:var(--shadow);font-size:15px;font-weight:500;transition:transform .16s ease-out,bottom .2s ease-out}
.launcher:active{transform:scale(.96)}
.launcher .icon{width:25px;height:25px}
.launcher>.down{width:24px;height:24px;display:none}
.launcher-face{display:contents}
.launcher:has(img){padding:0;overflow:hidden}
.launcher img{width:56px;height:56px;object-fit:cover}
.launcher>span{white-space:nowrap;padding-right:4px}
.launcher:has(img)>span{padding:0 18px 0 4px}
.launcher>span:empty{display:none}
.open .launcher-face,.open .launcher>span{display:none}
.open .launcher{padding:0 16px}
.open .launcher>.down{display:block}
.left .launcher{right:auto;left:var(--x)}
.avatar{position:relative;display:grid;place-items:center;flex:none;width:34px;height:34px;overflow:hidden;border-radius:50%}
.avatar.mark{background:var(--accent);color:var(--on-accent)}
.avatar.wisp{background:#e1ecff}
.avatar .face{position:absolute;top:11.54%;left:-8.33%;width:100.74%;height:116.21%}
.avatar img{width:100%;height:100%;object-fit:cover}
.field{display:flex;flex:1;align-items:center;gap:8px;min-width:0;width:100%;min-height:34px;color:var(--soft);font-size:15px;cursor:text}
.field span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.send{display:grid;place-items:center;flex:none;width:34px;height:34px;border-radius:var(--send);background:var(--accent);color:var(--on-accent)}
.send .icon{width:17px;height:17px}
.chips{display:flex;flex-wrap:wrap;gap:7px}
.chip{max-width:100%;padding:6px 11px;border:1px solid color-mix(in srgb,var(--accent) 60%,transparent);border-radius:var(--pill);background:var(--paper);color:var(--ink);font-size:12.5px;font-weight:500;line-height:18px;overflow-wrap:anywhere}
.chip:hover{border-color:var(--accent)}
.teaser{position:fixed;z-index:2147483000;bottom:calc(var(--low) + 70px);right:var(--x);width:290px;max-width:calc(100vw - 2*var(--x));border-radius:var(--bubble) var(--bubble) 4px var(--bubble);background:var(--paper);box-shadow:var(--deep);animation:teaser .28s cubic-bezier(.2,.8,.2,1) var(--teaser-delay,0s) backwards}
.left .teaser{right:auto;left:var(--x);border-radius:var(--bubble) var(--bubble) var(--bubble) 4px}
.open .teaser{display:none}
.teaser-text{display:flex;align-items:center;gap:12px;width:100%;padding:14px 40px 14px 14px;border-radius:inherit}
.teaser-close{position:absolute;top:2px;right:2px;display:grid;place-items:center;width:36px;height:36px;border-radius:99px;color:var(--soft)}
.teaser-close .icon{width:14px;height:14px}
.bar{position:fixed;z-index:2147483000;bottom:var(--low);left:50%;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;width:min(600px,calc(100vw - 32px));transform:translateX(-50%);transition:bottom .2s ease-out}
.bar .chips{justify-content:center}
.bar .chip{border-color:transparent;box-shadow:0 2px 8px rgba(17,17,24,.12)}
.bar-row{display:flex;align-items:center;gap:12px;padding:9px 10px;border:1px solid var(--line);border-radius:min(var(--field),28px);background:var(--paper);box-shadow:var(--deep)}
:host([data-scrolled]) .bar:not(:hover):not(:focus-within) .chips{display:none}
.is-bar.open .entry,.is-block.open .entry,.is-side.open .entry{display:none}
.tab{position:fixed;z-index:2147483000;top:calc(50% - var(--lift));right:0;display:flex;align-items:center;gap:10px;padding:16px 13px;border-radius:var(--bubble) 0 0 var(--bubble);background:var(--accent);color:var(--on-accent);box-shadow:0 0 0 2px var(--paper),var(--deep);font-weight:600;transform:translateY(-50%);writing-mode:vertical-rl}
.tab img{width:24px;height:24px;border-radius:50%;object-fit:cover}
.left .tab{right:auto;left:0;border-radius:0 var(--bubble) var(--bubble) 0}
.search-button{position:fixed;z-index:2147483000;bottom:var(--low);right:var(--x);display:flex;align-items:center;gap:10px;max-width:calc(100vw - 2*var(--x));padding:13px 12px 13px 16px;border:1px solid color-mix(in srgb,var(--ink) 30%,var(--paper));border-radius:var(--field);background:color-mix(in srgb,var(--ink) 7%,var(--paper));color:var(--ink);box-shadow:var(--deep);transition:bottom .2s ease-out}
.search-button>.icon{padding:7px;width:32px;height:32px;margin:-6px 0 -6px -8px;border-radius:50%;background:var(--accent);color:var(--on-accent)}
.search-button:hover{border-color:var(--ink)}
.left .search-button{right:auto;left:var(--x)}
.search-button kbd{min-width:22px;padding:1px 6px;border:1px solid var(--line);border-radius:5px;font:inherit;font-size:12px;line-height:18px;text-align:center}
.block{display:grid;gap:14px;width:100%;max-width:560px;padding:18px;border:1px solid var(--line);border-radius:var(--card);background:var(--paper)}
.block-heading{display:flex;align-items:center;gap:11px}
.block-heading b{display:block;font-size:16px;font-weight:600;line-height:22px}
.block-heading small{display:block;color:var(--soft);font-size:12.5px;line-height:17px}
.block .field{padding:8px 8px 8px 15px;border:1px solid var(--line);border-radius:var(--field);background:color-mix(in srgb,#fff 4%,var(--paper))}
.block .field:hover,.bar-row:hover{border-color:color-mix(in srgb,var(--ink) 40%,var(--paper))}
.layer[popover]{position:fixed;inset:0;width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;padding:0;background:none;color:inherit;overflow:visible}
.backdrop{display:none;position:fixed;inset:0;z-index:2147483000;background:rgba(15,15,21,.32)}
.frame{position:fixed;z-index:2147483001;bottom:calc(var(--low) + 70px);right:var(--x);width:364px;max-width:calc(100vw - 2*var(--x));height:var(--frame-height);max-height:calc(100dvh - var(--low) - 86px);border-radius:var(--card);overflow:hidden;background:var(--paper);color:var(--ink);box-shadow:var(--deep);transform-origin:bottom right;animation:enter .2s cubic-bezier(.2,.8,.2,1);transition:height .24s cubic-bezier(.2,.8,.2,1)}
.quiet .frame{animation:none}
.tall .frame{height:max(516px,var(--frame-height))}
.ready .frame{background:none;border-radius:var(--radius,20px)}
.left .frame{right:auto;left:var(--x);transform-origin:bottom left}
.frame[hidden]{display:none}
.frame:focus{outline:0}
iframe{position:absolute;inset:0;width:100%;height:100%;border:0;opacity:0;color-scheme:normal}
.ready iframe{opacity:1}
.state{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:32px;font:400 15px/1.5 system-ui,sans-serif;text-align:center}
.ready .state{display:none}
.state button{height:44px;padding:0 20px;border-radius:22px;border:1px solid var(--line)}
.state .main{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}
.is-bar .frame{bottom:var(--low);left:auto;right:var(--x);width:400px;max-height:calc(100dvh - var(--low) - 24px)}
.is-bar.dock-left:not(.sheet) .frame{right:auto;left:var(--x);transform-origin:bottom left}
.is-bar.tall .frame{height:max(560px,var(--frame-height))}
.is-side .frame{top:12px;bottom:12px;right:12px;width:min(420px,calc(100vw - 24px));max-width:none;height:auto;max-height:none;transform-origin:right;animation-name:slide}
.is-side.left .frame{right:auto;left:12px;animation-name:enter}
.is-search .frame{top:11vh;bottom:auto;left:0;right:0;margin:0 auto;width:min(680px,calc(100vw - 32px));max-width:none;max-height:80dvh;transform-origin:top}
.is-search.tall .frame{height:max(560px,var(--frame-height))}
.is-search.open .backdrop{display:block;background:rgba(15,15,21,.38)}
.is-block:not(.sheet) .frame{scroll-margin:16px 0 calc(16px + var(--lift));position:relative;z-index:auto;inset:auto;width:100%;max-width:560px;height:max(var(--height),var(--frame-height));max-height:none;box-shadow:none;animation:none}
.sheet .launcher,.sheet .search-button{right:min(var(--x),20px)}
.sheet.left .launcher,.sheet.left .search-button{right:auto;left:min(var(--x),20px)}
.sheet .teaser{right:min(var(--x),20px)}
.sheet.left .teaser{right:auto;left:min(var(--x),20px)}
.sheet .bar .chips,.sheet .search-button kbd{display:none}
.sheet .bar{bottom:calc(16px + var(--lift) + env(safe-area-inset-bottom,0px))}
.sheet .tab{top:calc(62% - var(--lift));padding:13px 11px}
.sheet.open:not(.is-block) .entry{display:none}
.sheet.is-block.open .entry{display:block}
.sheet.open .backdrop{display:block}
.sheet .frame{inset:auto 0 0;margin:0;width:100%;max-width:none;height:calc(100dvh - 114px);max-height:none;border-radius:26px 26px 0 0;animation:rise .28s cubic-bezier(.2,.8,.2,1)}
.sheet.is-bar .frame,.sheet.is-side .frame{height:calc(100dvh - 114px)}
.sheet.is-search .frame{inset:12px 12px auto;width:auto;max-width:680px;margin:0 auto;height:calc(100dvh - 96px);max-height:none;border-radius:var(--card);animation-name:enter}
:host([data-typing]:not([data-in-page])) .entry{display:none}
:host([data-aside]) .entry,.teaser[data-aside]{visibility:hidden}
.check{position:fixed;z-index:2147483002;top:16px;left:16px;width:340px;max-width:calc(100vw - 32px);padding:16px;border-radius:12px;background:#fff;color:#1c1b19;font:400 14px/1.5 system-ui,sans-serif;box-shadow:0 0 0 1px rgba(0,0,0,.1),0 12px 32px rgba(0,0,0,.2)}
.check b{display:block;margin-bottom:8px;font-weight:600}
.check ol{margin:0 0 8px;padding:0;list-style:none}
.check li{display:flex;justify-content:space-between;gap:12px;padding:4px 0}
.check .failed{color:#b3261e;font-weight:600}
.check code{font:12px ui-monospace,monospace}
@keyframes enter{from{opacity:0;transform:translateY(8px) scale(.98)}}
@keyframes teaser{from{opacity:0;transform:translateY(8px)}}
@keyframes slide{from{opacity:0;transform:translateX(24px)}}
@keyframes rise{from{transform:translateY(100%)}}
@media (max-height:640px){.sheet .frame{height:calc(100dvh - 24px);max-height:none}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
@media print{:host{display:none!important}}
`;

const fixedHost = { all: "initial", position: "fixed", top: "0", left: "0", width: "0", height: "0", "z-index": "2147483000", "font-family": "inherit" };
const hostRules = `:host([data-in-page]){all:initial!important;display:block!important;width:100%!important;margin:20px 0!important;font-family:inherit!important}:host([data-in-page][data-edge]){width:auto!important;max-width:560px!important;margin:40px auto!important;padding:0 16px!important}`;

export function applyStyles(root: ShadowRoot): void {
  const sheet = new CSSStyleSheet();
  const important = Object.entries(fixedHost).map(([name, value]) => `${name}:${value}!important`);
  sheet.replaceSync(`:host(:not([data-in-page])){${important.join(";")}}${hostRules}${rules}`);
  root.adoptedStyleSheets = [sheet];
}

function inkOn(color: string): string {
  return `color-mix(in srgb, ${textColorOn(color)} 93%, ${color})`;
}

export function paintHost(host: HTMLElement, look: Pick<LauncherConfig, "accent" | "background" | "corners"> & { offsetX: number; offsetY: number; height: number }): void {
  const shape = corners[look.corners];
  const values = {
    accent: look.accent,
    "on-accent": inkOn(look.accent),
    paper: look.background,
    ink: inkOn(look.background),
    x: `${look.offsetX}px`,
    y: `${look.offsetY}px`,
    height: `${look.height}px`,
    card: `${shape.card}px`,
    bubble: `${shape.bubble}px`,
    pill: `${shape.pill}px`,
    field: `${shape.field}px`,
    send: `${shape.send}px`,
  };
  for (const [name, value] of Object.entries(values)) {
    host.style.setProperty(`--${name}`, value);
  }
}
