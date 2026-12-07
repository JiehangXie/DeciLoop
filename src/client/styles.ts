/**
 * Styles of the browser half. Plain class names under the `dl-` prefix,
 * because an out-of-tree bundle has no CSS-module pipeline; each surface
 * mounts the stylesheet text it needs as a React element, inside its own
 * subtree. Every color, radius, and type size is a host theme token; the
 * translucent washes use `color-mix` so they follow the active theme.
 * @module deciloop/client/styles
 */

/** Bars, gauges, chips, and small controls that every surface draws. */
export const PARTS_CSS = `
.dl-icon{width:14px;height:14px;flex:none}
.dl-label{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.dl-label>svg{width:12px;height:12px;vertical-align:-2px;margin-right:4px}
.dl-rowsHead{display:grid;grid-template-columns:minmax(72px,156px) minmax(56px,1fr) 40px 64px;gap:8px;align-items:center;padding:0 0 5px;border-bottom:1px solid var(--dsw-alias-border-l1);font:var(--dsw-font-xxs-12);letter-spacing:.04em;color:var(--dsw-alias-label-tertiary)}
.dl-rowsHead>span:nth-child(3),.dl-rowsHead>span:nth-child(4){text-align:right}
.dl-rows{display:grid;gap:3px;margin:0;padding:0;list-style:none}
.dl-row{display:grid;grid-template-columns:minmax(72px,156px) minmax(56px,1fr) 40px 64px;gap:8px;align-items:center;min-height:23px;margin:0;padding:0 5px;border-radius:5px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-primary);transition:background .15s ease,box-shadow .15s ease}
.dl-row[data-kind='choice']{grid-template-columns:minmax(72px,150px) minmax(56px,1fr) 40px 20px}
.dl-row[data-dim='true']{color:var(--dsw-alias-label-secondary)}
.dl-row[data-selected='true']{background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,transparent),color-mix(in srgb,var(--dsw-alias-state-business-primary) 6%,transparent) 62%,transparent);box-shadow:inset 3px 0 0 var(--dsw-alias-state-business-primary)}
.dl-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code);font-size:11px}
.dl-name[data-none='true']{font-family:inherit;font-style:italic;color:var(--dsw-alias-label-tertiary)}
.dl-name[data-picked='true']{font-weight:600;color:var(--dsw-alias-label-primary)}
.dl-name>svg{width:11px;height:11px;vertical-align:-1px;margin-right:4px;color:var(--dsw-alias-label-tertiary)}
.dl-pickMark{display:inline-block;width:4px;height:4px;margin-right:5px;border-radius:50%;background:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent);vertical-align:2px}
.dl-bar{position:relative;flex:1 1 auto;min-width:24px;height:6px;border-radius:3px;background:color-mix(in srgb,var(--dsw-alias-border-l2) 55%,transparent);overflow:hidden;transition:height .15s ease,background .15s ease}
.dl-bar>i{position:absolute;top:0;bottom:0;left:0;border-radius:2px;background:linear-gradient(90deg,color-mix(in srgb,var(--dl-tone,var(--dsw-alias-state-business-primary)) 62%,transparent),var(--dl-tone,var(--dsw-alias-state-business-primary)));box-shadow:0 0 8px -2px color-mix(in srgb,var(--dl-tone,var(--dsw-alias-state-business-primary)) 70%,transparent);transition:width .3s cubic-bezier(.22,.61,.36,1)}
.dl-bar>i[data-dim='true']{background:var(--dsw-alias-label-tertiary);opacity:.4;box-shadow:none}
.dl-row[data-selected='true'] .dl-bar{height:8px}
.dl-row[data-selected='true'] .dl-bar>i{box-shadow:0 0 10px color-mix(in srgb,var(--dl-tone,var(--dsw-alias-state-business-primary)) 55%,transparent)}
.dl-row[data-selected='true'] .dl-name{color:var(--dsw-alias-label-primary);font-weight:600}
.dl-pct{min-width:40px;text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.dl-row[data-dim='false']>.dl-pct{color:var(--dsw-alias-label-primary);font-weight:500}
.dl-row[data-selected='true']>.dl-pct{color:var(--dsw-alias-state-business-primary);font-weight:700}
.dl-status{display:inline-flex;align-items:center;justify-content:flex-end;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);text-align:right;white-space:nowrap}
.dl-status[data-tone='accent']{color:var(--dsw-alias-state-business-primary);font-weight:500}
.dl-status[data-tone='success']{color:var(--dsw-alias-state-success-primary);font-weight:500}
.dl-status>svg{width:12px;height:12px;color:var(--dsw-alias-state-business-primary)}
.dl-gauge{display:grid;gap:5px}
.dl-segs{position:relative;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;height:8px;margin:4px 0 1px}
.dl-seg{border-radius:2px;background:var(--dsw-alias-border-l2);transition:background .2s ease}
.dl-seg[data-on='true']{background:var(--dl-tone);box-shadow:0 0 6px -2px var(--dl-tone)}
.dl-seg[data-tip='true']{opacity:.55}
.dl-scale{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);text-align:center}
.dl-scale>span{line-height:14px}
.dl-scale>span[data-active='true']{color:var(--dsw-alias-label-primary);font-weight:600}
.dl-picked{font:var(--dsw-font-xs-strong-13);color:var(--dsw-alias-label-primary)}
.dl-block{display:grid;gap:11px;align-content:start;box-sizing:border-box;min-width:0;padding:13px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:linear-gradient(180deg,var(--dsw-alias-bg-layer-2),var(--dsw-alias-bg-layer-1));box-shadow:inset 0 1px 0 color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent)}
.dl-blockHead{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.dl-blockTitle{display:inline-flex;align-items:center;gap:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xs-strong-13);letter-spacing:.01em;color:var(--dsw-alias-label-primary)}
.dl-blockTitle>svg{width:13px;height:13px;flex:none;color:var(--dsw-alias-state-business-primary)}
.dl-blockValue{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xs-strong-13);color:var(--dsw-alias-label-primary)}
.dl-blockValue[data-tone='success']{color:var(--dsw-alias-state-success-primary)}
.dl-blockValue[data-tone='warn']{color:var(--dsw-alias-state-warn-primary)}
.dl-blockValue[data-tone='danger']{color:var(--dsw-alias-state-error-primary)}
.dl-blockMeta{display:inline-flex;align-items:center;gap:6px;flex:none;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}
.dl-blockRow{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;flex-wrap:wrap}
.dl-blockFoot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-top:7px;border-top:1px solid var(--dsw-alias-border-l1);font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.dl-blockFoot[data-loaded='true']{color:var(--dsw-alias-state-business-primary);font-weight:500}
.dl-blockDivider{height:1px;background:var(--dsw-alias-border-l1)}
.dl-toolsetBox{display:grid;gap:9px;padding:11px 12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 18%,var(--dsw-alias-border-l1));border-radius:var(--dsw-radius-sm);background:linear-gradient(145deg,color-mix(in srgb,var(--dsw-alias-state-business-tertiary) 42%,var(--dsw-alias-bg-layer-1)),var(--dsw-alias-bg-layer-1) 58%);box-shadow:inset 0 1px 0 color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent),0 14px 30px -26px color-mix(in srgb,var(--dsw-alias-state-business-primary) 65%,transparent)}
.dl-toolsetTitle{display:inline-flex;align-items:center;gap:8px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.dl-toolsetTitle>strong{color:var(--dsw-alias-label-primary);font-weight:600}
.dl-toolsetRight{display:inline-flex;align-items:center;gap:8px;flex:none}
.dl-ring{position:relative;display:inline-grid;place-items:center;width:40px;height:40px;flex:none;border-radius:50%;background:conic-gradient(var(--dl-tone,var(--dsw-alias-state-business-primary)) var(--dl-ring,0deg),color-mix(in srgb,var(--dsw-alias-border-l2) 65%,transparent) 0);box-shadow:0 0 14px -8px var(--dl-tone,var(--dsw-alias-state-business-primary))}
.dl-ring::before{content:"";position:absolute;inset:4px;border-radius:50%;background:var(--dsw-alias-bg-layer-1)}
.dl-ringVal{position:relative;font-family:var(--ds-font-family-code);font-size:10px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);white-space:nowrap}
.dl-tools{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.dl-tool{display:inline-flex;align-items:center;gap:4px;max-width:100%;box-sizing:border-box;padding:1px 6px;border-radius:var(--dsw-radius-xs);border:1px solid transparent;font-family:var(--ds-font-family-code);font-size:11px;line-height:16px;white-space:nowrap}
.dl-tool>svg{width:11px;height:11px;flex:none}
.dl-tool[data-state='kept']{background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.dl-tool[data-state='revealed']{background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-state-success-primary)}
.dl-tool[data-state='hidden']{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-tertiary)}
.dl-hiddenGroup{display:grid;gap:2px;padding-top:2px}
.dl-chips{display:flex;flex-wrap:wrap;gap:6px}
.dl-chip{display:inline-flex;align-items:center;gap:5px;max-width:100%;box-sizing:border-box;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);line-height:16px}
.dl-chip>svg{width:12px;height:12px;flex:none}
.dl-chip>span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dl-chip[data-tone='accent']{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 25%,transparent);background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.dl-chip[data-tone='success']{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 25%,transparent);background:var(--dsw-alias-state-success-tertiary);color:var(--dsw-alias-state-success-primary)}
.dl-chip[data-tone='danger']{border-color:var(--dsw-alias-state-error-primary);background:transparent;color:var(--dsw-alias-state-error-primary)}
.dl-button{appearance:none;border:0;margin:0;padding:2px 6px;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-state-business-primary);font:var(--dsw-font-xxs-12);cursor:pointer;justify-self:start;transition:background .15s ease}
.dl-button:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dl-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dl-meter{position:relative;display:flex;height:6px;border-radius:3px;overflow:hidden;background:color-mix(in srgb,var(--dsw-alias-border-l2) 60%,transparent)}
.dl-meter>i{background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-business-primary) 70%,transparent),var(--dsw-alias-state-business-primary))}
.dl-meter>i+i{background:repeating-linear-gradient(135deg,var(--dsw-alias-border-l3) 0 3px,transparent 3px 6px)}
.dl-live{display:inline-flex;align-items:center;gap:6px}
.dl-live>i{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary)}
.dl-live[data-on='true']>i{background:var(--dsw-alias-state-success-primary);box-shadow:0 0 7px var(--dsw-alias-state-success-primary);animation:dl-pulse 1.6s ease-in-out infinite}
@keyframes dl-pulse{0%,100%{opacity:1}50%{opacity:.3}}
.dlv-json{max-height:340px;overflow:auto;margin:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);font-family:var(--ds-font-family-code);font-size:11px;line-height:1.6;tab-size:2;white-space:pre;color:var(--dsw-alias-label-secondary);scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
.dlv-jsonKey{color:var(--dsw-alias-state-business-primary);font-weight:500}
.dlv-jsonString{color:var(--dsw-alias-state-success-primary)}
.dlv-jsonNumber{color:var(--dsw-alias-state-warn-primary)}
.dlv-jsonBoolean{color:var(--dsw-alias-brand-primary);font-weight:600}
.dlv-jsonNull{color:var(--dsw-alias-label-tertiary);font-style:italic}
.dlv-jsonEmpty{padding:10px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);font:var(--dsw-font-xxs-12);line-height:1.6;color:var(--dsw-alias-label-tertiary)}
@media (prefers-reduced-motion:reduce){.dl-live[data-on='true']>i{animation:none}.dl-bar>i,.dl-row{transition:none}}
`

/** The Conversation View tab: a fixed header over a scrolling decision feed. */
export const VIEW_CSS = `
.dlv-root{display:flex;flex-direction:column;box-sizing:border-box;width:100%;height:100%;min-height:0;overflow:hidden;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent),transparent 200px),radial-gradient(120% 72% at 50% -16%,color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent),transparent 60%)}
.dlv-frame{display:flex;flex-direction:column;flex:1 1 0;min-height:0;box-sizing:border-box;width:100%;max-width:960px;margin:0 auto;padding:0 24px}
.dlv-head{position:relative;display:flex;flex:none;align-items:center;justify-content:space-between;gap:12px;padding:16px 0 13px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.dlv-head::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:1px;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--dsw-alias-state-business-primary) 38%,transparent),transparent);pointer-events:none}
.dlv-brand{display:inline-flex;align-items:center;gap:11px;min-width:0}
.dlv-mark{display:grid;place-items:center;width:36px;height:36px;flex:none;box-sizing:border-box;border-radius:11px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 32%,var(--dsw-alias-border-l1));background:linear-gradient(150deg,var(--dsw-alias-state-business-tertiary),var(--dsw-alias-bg-layer-2));box-shadow:0 10px 22px -16px color-mix(in srgb,var(--dsw-alias-state-business-primary) 70%,transparent),inset 0 1px 0 color-mix(in srgb,var(--dsw-alias-label-primary) 12%,transparent)}
.dlv-mark>svg{width:18px;height:18px;color:var(--dsw-alias-state-business-primary)}
.dlv-brandText{display:grid;gap:1px;min-width:0}
.dlv-title{font:var(--dsw-font-xs-strong-13);letter-spacing:.02em;color:var(--dsw-alias-label-primary);white-space:nowrap}
.dlv-subtitle{font:var(--dsw-font-xxs-12);letter-spacing:.05em;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dlv-side{display:inline-flex;align-items:center;gap:10px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.dlv-jump{appearance:none;margin:0;padding:3px 10px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-business-primary);font:var(--dsw-font-xxs-12);cursor:pointer;transition:background .15s ease,border-color .15s ease}
.dlv-jump:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,var(--dsw-alias-border-l1))}
.dlv-jump:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dlv-kpis{position:relative;display:grid;flex:none;grid-template-columns:repeat(auto-fit,minmax(128px,1fr));margin:12px 0 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-md);background:linear-gradient(180deg,var(--dsw-alias-bg-layer-2),var(--dsw-alias-bg-layer-1));box-shadow:inset 0 1px 0 color-mix(in srgb,var(--dsw-alias-label-primary) 5%,transparent),0 16px 34px -30px color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent);overflow:hidden}
.dlv-kpi{position:relative;display:grid;gap:3px;padding:9px 14px 10px;border-left:1px solid var(--dsw-alias-border-l1);min-width:0}
.dlv-kpi:first-child{border-left:0}
.dlv-kpi::before{content:"";position:absolute;top:0;left:12px;right:12px;height:1px;background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--dsw-alias-state-business-primary) 42%,transparent),transparent);opacity:0;transition:opacity .2s ease}
.dlv-kpi:hover::before{opacity:1}
.dlv-kpiLabel{font:var(--dsw-font-xxs-12);letter-spacing:.07em;color:var(--dsw-alias-label-tertiary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dlv-kpiVal{display:flex;align-items:baseline;gap:5px;min-width:0;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);white-space:nowrap}
.dlv-kpiNum{font-size:19px;line-height:24px;font-weight:650;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.dlv-kpiNum>small{margin-left:1px;font-size:11px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.dlv-kpiUnit{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);margin-left:-1px}
.dlv-kpiSub{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis}
.dlv-kpiSub[data-tone='danger']{color:var(--dsw-alias-state-error-primary);font-weight:500}
.dlv-spark{display:flex;align-items:flex-end;gap:2px;height:16px;flex:none;margin-left:auto;padding-left:8px;max-width:82px;overflow:hidden}
.dlv-spark>i{width:3px;min-height:2px;border-radius:1px;background:linear-gradient(180deg,var(--dsw-alias-state-business-primary),color-mix(in srgb,var(--dsw-alias-state-business-primary) 28%,transparent));opacity:.85}
.dlv-spark>i[data-failed='true']{background:var(--dsw-alias-state-error-primary);opacity:.8}
.dlv-scroll{position:relative;flex:1 1 0;min-height:0;overflow-y:auto;overscroll-behavior-y:none;padding-bottom:calc(var(--dsh-composer-height,152px) + 16px);scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
.dlv-empty{display:grid;justify-items:center;gap:8px;max-width:440px;margin:0 auto;padding:56px 24px;text-align:center;color:var(--dsw-alias-label-secondary)}
.dlv-empty>svg{width:40px;height:40px;margin-bottom:8px;color:var(--dsw-alias-label-tertiary);filter:drop-shadow(0 0 12px color-mix(in srgb,var(--dsw-alias-state-business-primary) 35%,transparent))}
.dlv-empty>strong{font:var(--dsw-font-xs-strong-13);color:var(--dsw-alias-label-primary)}
.dlv-empty>span{font:var(--dsw-font-xxs-12);line-height:1.6}
.dlv-turn{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:8px;margin:0;padding:12px 0 7px;background:var(--dsw-alias-bg-layer-1);font:var(--dsw-font-xxs-12);letter-spacing:.05em;color:var(--dsw-alias-label-tertiary)}
.dlv-turn>strong{color:var(--dsw-alias-label-secondary);font-weight:600}
.dlv-turnCount{padding:0 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);line-height:16px;font-variant-numeric:tabular-nums}
.dlv-turn::after{content:"";flex:1;height:1px;background:linear-gradient(90deg,var(--dsw-alias-border-l1),transparent)}
.dlv-list{margin:0;padding:2px 0 10px 8px;list-style:none}
.dlv-item{position:relative;padding-left:24px}
.dlv-item::before{content:"";position:absolute;left:5px;top:0;bottom:0;width:1px;background:linear-gradient(180deg,transparent,color-mix(in srgb,var(--dsw-alias-state-business-primary) 34%,var(--dsw-alias-border-l2)) 6%,color-mix(in srgb,var(--dsw-alias-state-business-primary) 34%,var(--dsw-alias-border-l2)) 94%,transparent)}
.dlv-item:first-child::before{top:22px}
.dlv-item:last-child::before{bottom:auto;height:22px}
.dlv-dot{position:absolute;left:-1px;top:17px;width:11px;height:11px;box-sizing:border-box;border:2px solid var(--dsw-alias-bg-layer-1);border-radius:50%;background:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,transparent),0 0 8px color-mix(in srgb,var(--dsw-alias-state-business-primary) 50%,transparent);transition:transform .18s ease,box-shadow .18s ease}
.dlv-item[data-kind='focus']>.dlv-dot{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-label-secondary);box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-label-secondary) 28%,transparent)}
.dlv-item[data-failed='true']>.dlv-dot{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-bg-layer-1);box-shadow:0 0 8px color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent)}
.dlv-item[data-open='true']>.dlv-dot{transform:scale(1.18);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent),0 0 13px color-mix(in srgb,var(--dsw-alias-state-business-primary) 65%,transparent)}
.dlv-card{position:relative;margin:4px 0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:linear-gradient(180deg,var(--dsw-alias-bg-layer-2),var(--dsw-alias-bg-layer-1));overflow:hidden;transition:border-color .18s ease,box-shadow .18s ease,transform .18s ease}
.dlv-card::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:linear-gradient(180deg,var(--dsw-alias-state-business-primary),color-mix(in srgb,var(--dsw-alias-state-business-primary) 38%,transparent) 70%,color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent));opacity:0;transition:opacity .18s ease;pointer-events:none}
.dlv-card:hover{border-color:var(--dsw-alias-border-l3);transform:translateY(-1px);box-shadow:0 16px 30px -24px color-mix(in srgb,var(--dsw-alias-label-primary) 65%,transparent)}
.dlv-card:hover::before,.dlv-card[data-open='true']::before{opacity:1}
.dlv-card[data-open='true']{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 46%,var(--dsw-alias-border-l2));background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-state-business-tertiary) 26%,var(--dsw-alias-bg-layer-2)),var(--dsw-alias-bg-layer-1) 22%);box-shadow:0 20px 44px -32px color-mix(in srgb,var(--dsw-alias-state-business-primary) 85%,transparent)}
.dlv-card[data-failed='true']{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 52%,var(--dsw-alias-border-l1))}
.dlv-card[data-failed='true']::before{background:linear-gradient(180deg,var(--dsw-alias-state-error-primary),transparent 78%)}
.dlv-toggle{display:grid;gap:7px;width:100%;box-sizing:border-box;padding:10px 14px 11px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .15s ease}
.dlv-toggle:hover,.dlv-card[data-open='true']>.dlv-toggle{background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-state-business-primary) 4%,transparent),transparent)}
.dlv-toggle:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
.dlv-toggleTop{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:0}
.dlv-toggleLeft{display:inline-flex;align-items:center;gap:9px;min-width:0}
.dlv-kind{display:inline-flex;align-items:center;gap:5px;padding:1.5px 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 24%,transparent);background:linear-gradient(135deg,var(--dsw-alias-state-business-tertiary),color-mix(in srgb,var(--dsw-alias-state-business-tertiary) 55%,var(--dsw-alias-bg-layer-2)));font:var(--dsw-font-xxs-12);font-weight:600;letter-spacing:.01em;color:var(--dsw-alias-state-business-primary);white-space:nowrap}
.dlv-kind[data-kind='focus']{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary)}
.dlv-kind>svg{width:11px;height:11px;flex:none}
.dlv-kind[data-failed='true']{background:transparent;border:1px solid var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.dlv-step{font:var(--dsw-font-xxs-12);letter-spacing:.03em;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.dlv-trigger{display:inline-flex;align-items:center;gap:4px;padding:1.5px 8px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 36%,transparent);background:linear-gradient(135deg,color-mix(in srgb,var(--dsw-alias-state-business-tertiary) 80%,transparent),transparent);font:var(--dsw-font-xxs-12);font-weight:600;letter-spacing:.02em;color:var(--dsw-alias-state-business-primary);white-space:nowrap}
.dlv-trigger>svg{width:11px;height:11px;flex:none}
.dlv-toggleRight{display:inline-flex;align-items:center;gap:9px;flex:none;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary)}
.dlv-cost{font-variant-numeric:tabular-nums}
.dlv-chevron{display:grid;place-items:center;width:19px;height:19px;flex:none;border-radius:50%;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);transition:transform .16s ease,border-color .16s ease}
.dlv-chevron>svg{width:11px;height:11px}
.dlv-card[data-open='true'] .dlv-chevron{transform:rotate(180deg);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,var(--dsw-alias-border-l1));color:var(--dsw-alias-state-business-primary)}
.dlv-toggleBot{display:flex;align-items:center;gap:10px;min-width:0}
.dlv-miniMeter{width:56px;flex:none}
.dlv-sum{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.dlv-sum[data-failed='true']{color:var(--dsw-alias-state-error-primary)}
.dlv-picks{display:flex;align-items:center;gap:4px;min-width:0;padding-top:1px}
.dlv-picksLabel{flex:none;font:var(--dsw-font-xxs-12);letter-spacing:.06em;color:var(--dsw-alias-label-tertiary)}
.dlv-pick{box-sizing:border-box;max-width:150px;padding:1px 7px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 36%,transparent);background:var(--dsw-alias-state-business-tertiary);font-family:var(--ds-font-family-code);font-size:10.5px;line-height:16px;color:var(--dsw-alias-state-business-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dlv-pickMore{flex:none;padding:1px 6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);font:var(--dsw-font-xxs-12);font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);line-height:16px}
.dlv-body{border-top:1px solid var(--dsw-alias-border-l1);background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent),transparent 70%)}
.dlv-sec{display:grid;gap:9px;padding:11px 14px;border-top:1px solid var(--dsw-alias-border-l1)}
.dlv-sec:first-child{border-top:0}
.dlv-secHead{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dlv-meta{display:flex;flex-wrap:wrap;gap:5px 7px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dlv-meta>span{display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 70%,transparent);line-height:16px}
.dlv-metaCode{font-family:var(--ds-font-family-code);font-size:11px;color:var(--dsw-alias-label-secondary);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,var(--dsw-alias-border-l1))}
.dlv-request{display:flex;align-items:baseline;gap:7px;padding:6px 10px;border:1px dashed color-mix(in srgb,var(--dsw-alias-state-business-primary) 30%,var(--dsw-alias-border-l1));border-radius:var(--dsw-radius-sm);background:color-mix(in srgb,var(--dsw-alias-state-business-tertiary) 30%,transparent);font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.dlv-requestLabel{flex:none;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-state-business-primary)}
.dlv-requestText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.dlv-blocks{grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:11px}
.dlv-blocks>.dl-block[data-span='full']{grid-column:1/-1}
.dlv-error{position:relative;display:grid;gap:4px;padding:8px 11px 8px 13px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 55%,transparent);border-radius:var(--dsw-radius-sm);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 6%,transparent);color:var(--dsw-alias-state-error-primary);font:var(--dsw-font-xxs-12)}
.dlv-error::before{content:"";position:absolute;left:0;top:0;bottom:0;width:2px;border-radius:2px;background:var(--dsw-alias-state-error-primary)}
.dlv-error>span{color:var(--dsw-alias-label-secondary)}
.dlv-exchange{display:grid;gap:10px;min-width:0}
.dlv-exchangePane{display:grid;gap:6px;min-width:0}
.dlv-exchangeHead{display:flex;align-items:center;justify-content:space-between;gap:8px}
.dlv-exchangeLabel{font:var(--dsw-font-xxs-12);letter-spacing:.06em;color:var(--dsw-alias-label-secondary)}
.dlv-exchangeWire{flex:none;padding:0 7px;border-radius:999px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 24%,var(--dsw-alias-border-l1));background:var(--dsw-alias-bg-layer-2);font:var(--dsw-font-xxs-12);line-height:16px;color:var(--dsw-alias-label-secondary)}
@media (prefers-reduced-motion:reduce){.dlv-card,.dlv-card:hover,.dlv-dot,.dlv-chevron{transition:none;transform:none}.dlv-card:hover{transform:none}}
`

/** The Session panel section: a few dense rows. */
export const SECTION_CSS = `
.dls-root{display:grid;gap:7px;padding:2px 0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.dls-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:18px}
.dls-row>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right;color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.dls-row[data-tone='danger']>span:last-child{color:var(--dsw-alias-state-error-primary)}
.dls-model{font-family:var(--ds-font-family-code);font-size:11px}
.dls-meterWrap,.dls-gaugeWrap{display:inline-flex;align-items:center;gap:8px;min-width:0}
.dls-meterWrap>.dl-meter{width:76px;flex:none}
.dls-gaugeWrap>.dl-gauge{width:64px;flex:none}
.dls-gaugeWrap .dl-segs{margin:0}
.dls-level{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dls-level[data-tone='danger']{color:var(--dsw-alias-state-error-primary)}
.dls-level[data-tone='warn']{color:var(--dsw-alias-state-warn-primary)}
.dls-level[data-tone='success']{color:var(--dsw-alias-state-success-primary)}
.dls-empty{color:var(--dsw-alias-label-tertiary)}
`
/** The router tool row in the conversation: the wire entry plus the tool it dispatches. */
export const TOOL_VIEW_CSS = `
.dlt-summary{display:inline-flex;align-items:center;gap:6px;min-width:0;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12)}
.dlt-inspect{appearance:none;display:inline-flex;align-items:center;gap:4px;margin:0;padding:2px 6px;border:0;border-radius:var(--dsw-radius-xs);background:transparent;color:var(--dsw-alias-state-business-primary);font:var(--dsw-font-xxs-12);cursor:pointer}
.dlt-sep{flex:none;color:var(--dsw-alias-label-tertiary);opacity:.7}
.dlt-target{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:var(--ds-font-family-code);font-size:11px;font-weight:600;color:var(--dsw-alias-state-business-primary)}
.dlt-state{flex:none;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font:var(--dsw-font-xxs-12);line-height:15px;color:var(--dsw-alias-label-tertiary)}
.dlt-state[data-tone='running']{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 28%,var(--dsw-alias-border-l1));background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary)}
.dlt-state[data-tone='error']{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 40%,var(--dsw-alias-border-l1));background:transparent;color:var(--dsw-alias-state-error-primary)}
.dlt-state[data-tone='stopped']{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 40%,var(--dsw-alias-border-l1));background:transparent;color:var(--dsw-alias-state-warn-primary)}
.dlt-body{display:grid;gap:8px;margin:8px 0 4px}
.dlt-label{font:var(--dsw-font-xxs-12);letter-spacing:.06em;color:var(--dsw-alias-label-tertiary)}
.dlt-output{max-height:340px;overflow:auto;margin:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);font-family:var(--ds-font-family-code);font-size:11px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
`
